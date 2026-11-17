// 数据包流水线：取数 → 构建 → 验收 →（可选）部署，一条命令从零到出包。
// remote 走 ss-lua/ss-data 稀疏克隆（纯 TS），local 走本机游戏目录的 arcx（需 python 与 JDK）。
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SOURCE_DIRS, fetchSources, type SourceResult } from './fetch-sources'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VT = join(ROOT, 'work')

const argv = process.argv.slice(2)
const flag = (name: string): boolean => argv.includes(`--${name}`)
const opt = (name: string, fallback?: string): string | undefined => {
  const i = argv.indexOf(`--${name}`)
  // 下一个 token 以 -- 开头说明是另一个旗标，不是本项的值
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback
}

let stepNo = 0
const OUT = resolve(opt('out', join(VT, 'pkg-full')))
const SOURCES = resolve(opt('sources', join(VT, 'sources')))
const DEPLOY = flag('deploy') ? resolve(opt('deploy', join(ROOT, '..', 'story-data')) as string) : null
// 官方布局随仓库分发（只有脚本 id 与车道号），否则云端与本地出来的线路图列位不一致
function resolveLayout(): string | null {
  for (const p of [join(ROOT, 'assets', 'mainline-layout.json'), join(ROOT, '..', 'mainline-layout.json')]) {
    if (existsSync(p)) return p
  }
  return null
}
const DEFAULT_GAME_DIR = 'D:\\bilibili Game\\StellaSora\\StellaSora Game\\Persistent_Store'

type Mode = 'remote' | 'local'

// 步骤号自增，两种模式共用同一套编号
function step(msg: string): void {
  stepNo += 1
  console.log(`\n[步骤 ${stepNo}] ${msg}`)
}

function die(msg: string): never {
  console.error(`\n✗ 流水线中止：${msg}`)
  process.exit(1)
}

// rmSync 在本机 Windows 上对部分目录静默失败，全清重建必须手动递归删并在删后断言
function rmDirSafe(dir: string): void {
  if (!existsSync(dir)) return
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else unlinkSync(p)
    }
    rmdirSync(d)
  }
  walk(dir)
  if (existsSync(dir)) die(`目录删除后仍存在（rmSync 静默失败类问题）：${dir}`)
}

function run(cmd: string, args: string[], what: string, cwd = ROOT): string {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) die(`${what} 退出码 ${r.status}\n${(r.stderr || r.stdout || '').slice(0, 2000)}`)
  return `${r.stdout || ''}${r.stderr || ''}`
}

function findExe(candidates: string[], probeArgs: string[], what: string): string {
  for (const c of candidates) {
    const r = spawnSync(c, probeArgs, { encoding: 'utf8', windowsHide: true })
    if (r.status === 0) return c
  }
  die(`找不到 ${what}，候选：${candidates.join(' , ')}`)
}

// auto：有 NOVA_GAME_DIR 走本机解包，否则走第三方仓库
function resolveMode(): Mode {
  const wanted = opt('source', 'auto')
  if (wanted === 'local' || wanted === 'remote') return wanted
  if (wanted !== 'auto') die(`--source 只能是 auto/local/remote，收到 ${wanted}`)
  const gameDir = process.env.NOVA_GAME_DIR ?? DEFAULT_GAME_DIR
  return existsSync(gameDir) ? 'local' : 'remote'
}

const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')

interface BuildInputs {
  lua: string
  preset: string
  data: string
  lang: string
  decompiled?: string
}

// ---------- 本机解包：python 解 arcx，java 反编译 LuaS ----------

function buildPathsFromUnpack(): BuildInputs {
  const LUA2 = join(VT, 'unpacked2', 'lua2')
  const DATA2 = join(VT, 'unpacked2', 'data2')
  const CONFIG = join(LUA2, 'game', 'ui', 'avg', '_cn', 'config')
  const PRESET = join(LUA2, 'game', 'ui', 'avg', '_cn', 'preset')

  const PY = findExe(['python', 'py'], ['-X', 'utf8', '-c', 'print(1)'], 'python（arcx 解包需要）')
  const JAVA = findExe(
    ['java', 'C:\\Program Files\\Java\\jdk-27\\bin\\java.exe', 'C:\\Program Files\\Java\\jdk-21\\bin\\java.exe'],
    ['-version'],
    'java（unluac 需要）',
  )

  if (argv.includes('--no-unpack')) {
    step('跳过解包（--no-unpack，复用已有 work/unpacked2）')
  } else {
    step('解包游戏 arcx（data + lua）')
    run(PY, ['-X', 'utf8', join(ROOT, 'tools', 'unpack.py')], 'python 解包')
  }
  for (const d of [CONFIG, PRESET, join(DATA2, 'bin'), join(DATA2, 'language', 'zh_cn')]) {
    if (!existsSync(d)) die(`缺目录 ${d}（先跑一次不带 --no-unpack 的全链）`)
  }

  step('hash 文件名还原（LuaS source 串 → lua2-named）')
  const named = restoreHashNames(LUA2)

  step('合并 config 全集 → work\\config-full')
  const configFull = mergeConfigFull(CONFIG, named)
  step('文件名按 LuaS 源路径归一（大小写对齐游戏原名）')
  normalizeConfigCase(configFull)

  step('LuaS → 标准 5.3 重编码')
  const reencode = join(VT, '_luas-reencode.cjs')
  if (!existsSync(reencode)) die(`缺 ${reencode}（LuaS 变体重编码脚本，非仓库产物）`)
  reencodeDir(reencode, configFull, join(VT, 'classes2'), 'config')
  reencodeDir(reencode, PRESET, join(VT, 'classes-preset2'), 'preset')

  step('unluac 反编译')
  decompileDir(JAVA, join(VT, 'classes2'), join(VT, 'decompiled2'), 'config')
  decompileDir(JAVA, join(VT, 'classes-preset2'), join(VT, 'decompiled-preset2'), 'preset')

  return {
    lua: configFull,
    preset: join(VT, 'decompiled-preset2'),
    data: DATA2,
    lang: join(DATA2, 'language', 'zh_cn'),
    decompiled: join(VT, 'decompiled2'),
  }
}

// hash 命名的 LuaS 字节码靠主 proto 的 source 串还原原始路径，否则主线缺章
function restoreHashNames(lua2: string): number {
  const named = join(VT, 'lua2-named')
  rmDirSafe(named)
  const hashes = readdirSync(lua2).filter((f) => /^[0-9a-f]{16}\.lua$/i.test(f))
  if (hashes.length === 0) {
    console.log('无 hash 命名 lua，跳过')
    return 0
  }
  const destDir = join(named, 'Game', 'UI', 'Avg', '_cn', 'Config')
  mkdirSync(destDir, { recursive: true })
  let ok = 0
  let noSource = 0
  for (const h of hashes) {
    const buf = readFileSync(join(lua2, h))
    if (buf.subarray(0, 4).toString('latin1') !== '\x1bLua' || buf[4] !== 0x53) {
      noSource++
      continue
    }
    // 主 proto 的 source 串：p33 是主闭包 nupvalues，p34 是 1 字节长度前缀（含尾 \0）
    const srcLen = buf[34]
    if (!srcLen) {
      noSource++
      continue
    }
    const src = buf.subarray(35, 35 + srcLen - 1).toString('latin1')
    const m = /Config\\([^\\]+\.lua)$/i.exec(src)
    if (!m) {
      noSource++
      continue
    }
    copyFileSync(join(lua2, h), join(destDir, m[1]))
    ok++
  }
  console.log(`hash 还原：${ok}/${hashes.length}（无 source 或非 config：${noSource}）`)
  if (ok === 0) die('hash lua 一个都没还原成（LuaS source 解析失效？）')
  return ok
}

function mergeConfigFull(config: string, hashRestored: number): string {
  const out = join(VT, 'config-full')
  rmDirSafe(out)
  mkdirSync(out, { recursive: true })
  for (const f of readdirSync(config).filter((x) => x.endsWith('.lua'))) {
    writeFileSync(join(out, f), readFileSync(join(config, f)))
  }
  let merged = 0
  if (hashRestored > 0) {
    const namedCfg = join(VT, 'lua2-named', 'Game', 'UI', 'Avg', '_cn', 'Config')
    for (const f of readdirSync(namedCfg).filter((x) => x.endsWith('.lua'))) {
      // 命名 config 与 hash 还原名理论上零重叠，重叠时保留命名版
      if (existsSync(join(out, f))) continue
      copyFileSync(join(namedCfg, f), join(out, f))
      merged++
    }
  }
  const total = readdirSync(out).filter((x) => x.endsWith('.lua')).length
  console.log(`config 全集：${total} 篇（命名 ${total - merged} + hash 还原 ${merged}）`)
  return out
}

// 包里 id 必须与游戏原名一致：HashName.lst 的路径全小写，靠 LuaS 头部 source 串恢复大小写
function normalizeConfigCase(configFull: string): number {
  const files = readdirSync(configFull).filter((f) => f.endsWith('.lua'))
  const isSep = (c: string): boolean => c.charCodeAt(0) === 92 || c === '/'
  const sourceName = (buf: Buffer): string | null => {
    if (buf[0] !== 0x1b || buf.toString('latin1', 1, 4) !== 'Lua' || buf[4] !== 0x53) return null
    const srcLen = buf[34]
    if (!srcLen) return null
    const src = buf.subarray(35, 35 + srcLen - 1).toString('latin1')
    const at = src.lastIndexOf('Config')
    if (at < 0) return null
    let base = src.slice(at + 'Config'.length)
    let i = 0
    while (i < base.length && isSep(base[i] as string)) i++
    base = base.slice(i)
    if (!base.toLowerCase().endsWith('.lua')) return null
    for (const ch of base) if (isSep(ch)) return null
    return base
  }
  const renames: [string, string][] = []
  for (const f of files) {
    const base = sourceName(readFileSync(join(configFull, f)))
    if (base !== null && base !== f) renames.push([f, base])
  }
  if (renames.length === 0) {
    console.log('文件名已与源路径一致，跳过')
    return 0
  }
  const existing = new Set(files)
  for (const [from, to] of renames) {
    if (existing.has(to)) die(`改名冲突：${from} → ${to}（目标已存在）`)
  }
  // 先落临时名再改终名，避免 A→B 与 B→C 这类链式改法互相覆盖
  const staged = renames.map(([from]) => [from, from + '.tmp'] as [string, string])
  for (const [from, tmp] of staged) renameSync(join(configFull, from), join(configFull, tmp))
  renames.forEach(([, to], i) => renameSync(join(configFull, staged[i][1] as string), join(configFull, to)))
  console.log(`改名 ${renames.length} 个（例：${renames[0][0]} → ${renames[0][1]}）`)
  return renames.length
}

function reencodeDir(script: string, inDir: string, outDir: string, tag: string): void {
  rmDirSafe(outDir)
  mkdirSync(outDir, { recursive: true })
  const out = run('node', [script, inDir, outDir], `reencode ${tag}`)
  const m = /ok:\s*(\d+)\s+fail:\s*(\d+)/.exec(out)
  if (m === null) die(`reencode 输出无法解析：${out.slice(0, 400)}`)
  if (Number(m[2]) !== 0) die(`${tag} 重编码失败 ${m[2]} 个：\n${out.slice(0, 1500)}`)
  console.log(`${tag}: ${m[1]} ok / 0 fail`)
}

function decompileDir(java: string, classesDir: string, outDir: string, tag: string): void {
  rmDirSafe(outDir)
  mkdirSync(outDir, { recursive: true })
  const classes = readdirSync(classesDir).filter((f) => f.endsWith('.class'))
  if (classes.length === 0) die(`${classesDir} 没有 .class`)
  const jar = join(VT, 'unluac.jar')
  if (!existsSync(jar)) die(`缺 ${jar}（unluac 反编译器）`)
  const fails: string[] = []
  for (const f of classes) {
    const r = spawnSync(java, ['-jar', jar, join(classesDir, f)], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    })
    if (r.status !== 0) {
      fails.push(`${f}: exit ${r.status}`)
      continue
    }
    const text = r.stdout ?? ''
    if (!/^return\s*\{/.test(text.replace(/^\uFEFF/, ''))) {
      fails.push(`${f}: 输出不是 return {...}`)
      continue
    }
    writeFileSync(join(outDir, f.replace(/\.class$/, '.lua')), text, 'utf8')
  }
  if (fails.length) die(`${tag} 反编译失败 ${fails.length}/${classes.length}：\n${fails.slice(0, 10).join('\n')}`)
  console.log(`${tag}: ${classes.length} 个全部反编译成功（无 BOM）`)
}

// ---------- 第三方仓库取数 ----------

function fetchInputs(): { inputs: BuildInputs; sources: SourceResult[] } {
  step(`取数（ss-lua + ss-data）→ ${SOURCES}`)
  if (argv.includes('--no-fetch')) {
    console.log('跳过取数（--no-fetch，复用已有目录）')
  }
  const sources = fetchSources(SOURCES, { offline: argv.includes('--offline') || argv.includes('--no-fetch') })
  const lua = join(SOURCES, SOURCE_DIRS.lua)
  const data = join(SOURCES, SOURCE_DIRS.data)
  const inputs: BuildInputs = {
    lua: join(lua, 'Config'),
    preset: join(lua, 'Preset'),
    data,
    lang: join(data, 'language', 'zh_CN'),
  }
  for (const d of [inputs.lua, inputs.preset, join(data, 'bin'), inputs.lang]) {
    if (!existsSync(d)) die(`缺目录 ${d}（取数不完整）`)
  }
  return { inputs, sources }
}

// ---------- 构建 ----------

function buildPackage(inputs: BuildInputs): void {
  step('构建数据包')
  rmDirSafe(OUT)
  const args = [
    TSX,
    join(ROOT, 'scripts', 'build-data-package.ts'),
    '--lua', inputs.lua,
    '--data', inputs.data,
    '--lang', inputs.lang,
    '--preset', inputs.preset,
    '--out', OUT,
  ]
  if (inputs.decompiled !== undefined) args.push('--decompiled', inputs.decompiled)
  const layout = resolveLayout()
  if (layout !== null) args.push('--layout', layout)
  else console.log('  ⚠ 未找到 mainline-layout.json，主线线路图将使用推算布局')
  run('node', args, 'build-data-package')
}

// ---------- 验收 ----------

function verifyPackage(): void {
  step('验收数据包')
  const readJson = (p: string): any => JSON.parse(readFileSync(join(OUT, p), 'utf8'))
  const manifest = readJson('manifest.json')
  const needCaps = ['stories', 'phone', 'speakers', 'contacts', 'sexWords', 'search']
  const missingCaps = needCaps.filter((k) => manifest.capabilities?.[k] !== true)
  if (missingCaps.length) die(`capabilities 缺 ${missingCaps.join(',')}——preset/decompiled 参数大概率没生效`)

  const stories = readJson('stories/index.json').stories
  const withCmd = stories.filter((s: any) => (s.commandCount ?? 0) > 0).length
  const titled = stories.filter((s: any) => (s.title ?? '') !== '').length
  console.log(`剧本 ${stories.length} 篇：带命令流 ${withCmd}、有标题 ${titled}`)
  if (withCmd !== stories.length) die(`有 ${stories.length - withCmd} 篇 commandCount=0（解析链断了？）`)
  if (titled !== stories.length) die(`有 ${stories.length - titled} 篇无标题（SetIntro/firstTalk 提取失效？）`)

  const contacts = readJson('contacts.json').contacts
  if (contacts.length === 0) die('contacts.json 为空')
  const unnamed = contacts.filter((c: any) => (c.name ?? '') === '')
  if (unnamed.length) die(`contacts 有 ${unnamed.length}/${contacts.length} 条无名字`)
  console.log(`联系人 ${contacts.length} 条全有名，如 ${contacts[0].id}=${contacts[0].name}`)

  const names = readJson('speakers.json').names ?? {}
  for (const k of ['avg3_133', 'avg1_103']) {
    if (!names[k]) die(`speakers 缺键 ${k}（AvgCharacter 解析失效？）`)
  }
  // cg_npc133 的 NPC 是 avg3_133=波西亚，avg1_133=夏花 属于另一套编号空间，绝不能互串
  if (names.avg3_133 === names.avg1_133) die('avg3_133 与 avg1_133 同名——NPC/联系人编号空间串了')

  const speakersDoc = readJson('speakers.json')
  const narrationIds = speakersDoc.narrationIds ?? []
  const playerTalkIds = speakersDoc.player?.talkIds ?? []
  if (!narrationIds.includes('0') || !playerTalkIds.includes('1')) {
    die(`说话人旁白/玩家归类丢失（narrationIds=${JSON.stringify(narrationIds)} talkIds=${JSON.stringify(playerTalkIds)}）`)
  }

  const sexWords = readJson('sex-words.json').words ?? {}
  const sex1 = sexWords['1']
  if (Object.keys(sexWords).length < 20 || sex1 === undefined || sex1.female === '' || sex1.male === '') {
    die(`sex-words.json 不全：${Object.keys(sexWords).length} 条，SEX1=${JSON.stringify(sex1)}`)
  }
  if (sex1.female === sex1.male) die(`sex-words.json SEX1 男女词相同（${sex1.female}）`)
  console.log(`性别代词 ${Object.keys(sexWords).length} 条，SEX1 女=${sex1.female} 男=${sex1.male} ✓`)

  const topoDoc = readJson('catalog/mainline-topo.json')
  const bbmIds = new Set(stories.map((s: any) => s.id.toLowerCase()))
  const battleNodes = (topoDoc.chapters ?? []).flatMap((c: any) => (c.nodes ?? []).filter((n: any) => n.kind === 'battle'))
  const orphanBattles: string[] = []
  for (const c of topoDoc.chapters ?? []) {
    for (const n of c.nodes ?? []) {
      if (n.kind !== 'battle' || n.storyId !== undefined) continue
      if (typeof n.script !== 'string' || !/^bam/i.test(n.script)) continue
      const cand = n.script.toLowerCase().replace(/^bam/, 'bbm')
      if (bbmIds.has(cand)) orphanBattles.push(`${c.chapter}/${n.code}→${cand}`)
    }
  }
  if (orphanBattles.length) die(`战斗节点漏挂战斗气泡：${orphanBattles.slice(0, 5).join('、')}`)
  console.log(`战斗节点 ${battleNodes.length} 个，已关联战斗气泡 ${battleNodes.filter((n: any) => n.storyId !== undefined).length} 个 ✓`)

  const diagsDoc = readJson('diagnostics.json')
  const diags = Array.isArray(diagsDoc) ? diagsDoc : (diagsDoc.items ?? [])
  // info 是构建期的正常登记（如变体去重计数），只有 warn/error 算失败
  const diagBad = diags.filter((d: any) => d.level !== 'info')
  if (diagBad.length !== 0) die(`diagnostics 有 ${diagBad.length} 条告警/错误：${JSON.stringify(diagBad.slice(0, 3))}`)

  console.log(`\n✓ 数据包通过验收：${OUT}`)
}

// ---------- 部署 ----------

function deployPackage(): void {
  if (DEPLOY === null) return
  step(`部署到 ${DEPLOY}`)
  if (resolve(DEPLOY) === resolve(OUT)) die('部署目录与输出目录相同，跳过自我覆盖')
  // 红线：数据不入库，只允许落到已被 gitignore 的 public/data
  const publicData = join(ROOT, 'public', 'data')
  if (DEPLOY.startsWith(join(ROOT, 'public')) && resolve(DEPLOY) !== publicData) {
    die(`红线：public/ 下只允许部署到 public/data，收到 ${DEPLOY}`)
  }
  if (!existsSync(DEPLOY)) console.warn(`⚠ ${DEPLOY} 不是既有数据目录`)

  const copyOver = (src: string, dest: string): void => {
    mkdirSync(dest, { recursive: true })
    for (const e of readdirSync(src, { withFileTypes: true })) {
      const s = join(src, e.name)
      const d = join(dest, e.name)
      if (e.isDirectory()) copyOver(s, d)
      else {
        if (existsSync(d)) unlinkSync(d)
        copyFileSync(s, d)
      }
    }
  }
  // 全清重建：只增不删的复制会残留旧版孤儿文件，制造「数据缺一大半」假象
  for (const sub of ['catalog', 'stories', 'text', 'search']) {
    rmDirSafe(join(DEPLOY, sub))
  }
  copyOver(OUT, DEPLOY)

  const idx = JSON.parse(readFileSync(join(DEPLOY, 'stories', 'index.json'), 'utf8')).stories
  const files = new Set(readdirSync(join(DEPLOY, 'stories')))
  const missing = idx.filter((s: any) => !files.has(`${s.id}.json`))
  if (missing.length) die(`部署后 index 有 ${missing.length} 篇缺文件：${missing.slice(0, 5).map((s: any) => s.id).join(',')}`)
  const served = JSON.parse(readFileSync(join(DEPLOY, 'manifest.json'), 'utf8'))
  const built = JSON.parse(readFileSync(join(OUT, 'manifest.json'), 'utf8'))
  if (served.version !== built.version) die(`部署后版本不一致：${served.version} ≠ ${built.version}`)
  console.log(`部署一致性 OK（index ${idx.length} 篇 / 磁盘 ${files.size} 个文件 / manifest ${served.version}）`)
}

function main(): void {
  if (!existsSync(TSX)) die(`缺 ${TSX}（npm install 可恢复）`)
  const mode = resolveMode()
  console.log(`模式：${mode}${mode === 'local' ? '' : `（源 ${SOURCES}）`}`)

  let inputs: BuildInputs
  if (mode === 'local') {
    inputs = buildPathsFromUnpack()
  } else {
    inputs = fetchInputs().inputs
  }

  buildPackage(inputs)
  verifyPackage()
  deployPackage()

  console.log('  （红线自查：产物不在 public/ 下，不入库）')
}

main()
