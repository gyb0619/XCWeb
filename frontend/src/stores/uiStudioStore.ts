import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type {
  CanvasInteractionMode,
  ElementApiCallItem,
  PositionControlMode,
  SelectedElementContext,
  StudioAgentMessage,
  StudioDependencyItem,
  StudioPersistedState,
  StudioSceneItem,
  StudioSnapshot,
  StudioStyleOverrideRule,
  StudioTemplateId,
  StudioVirtualFile,
  UiPatchBundle,
  UiPatchOperation,
  ViewportPreset,
} from '../types/uiStudio.ts'
import { analyzeElementApiCalls } from '../utils/uiStudioApiInspector.ts'
import { createStudioBridgeToken } from '../utils/uiStudioBridge.ts'
import {
  buildCleanExportFiles,
  compileStudioProject,
  stripStudioArtifactsAndBuildCleanHtml,
} from '../utils/uiStudioCompiler.ts'
import { idbGetStudioState, idbSaveStudioState } from '../utils/uiStudioIdb.ts'
import {
  applyUiPatchOperationsToVfs,
  compileOverrideRulesToCss,
  normalizeCssPropertyName,
} from '../utils/uiStudioPatch.ts'
import {
  cloneTemplateFiles,
  getStudioTemplateById,
  inferStudioFileKind,
  normalizeStudioPath,
} from '../utils/uiStudioTemplates.ts'

const MAX_SNAPSHOTS = 40
const STUDIO_PERSIST_ID = 'default_workspace'

export interface ManualStyleChangePayload {
  selector: string
  xcNodeId?: string
  media?: string
  styles: Record<string, string>
  recordSnapshot?: boolean
  summary?: string
}

function createUid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function cloneOverrides(rules: StudioStyleOverrideRule[]): StudioStyleOverrideRule[] {
  return rules.map((r) => ({
    ...r,
    styles: { ...r.styles },
  }))
}

function filesToRecord(fileList: StudioVirtualFile[]): Record<string, string> {
  const map: Record<string, string> = {}
  for (const f of fileList) {
    map[normalizeStudioPath(f.path)] = f.content
  }
  return map
}

function recordToFiles(record: Record<string, string>): StudioVirtualFile[] {
  const now = Date.now()
  return Object.entries(record).map(([path, content]) => ({
    path: normalizeStudioPath(path),
    content,
    kind: inferStudioFileKind(path),
    updatedAt: now,
  }))
}

function stripCommonRootFolder(items: Array<{ path: string; content: string }>): Array<{ path: string; content: string }> {
  if (items.length === 0) return items
  const splitPaths = items.map((i) => normalizeStudioPath(i.path).split('/'))
  const firstSegment = splitPaths[0][0]
  if (
    splitPaths.every((parts) => parts.length > 1 && parts[0] === firstSegment)
  ) {
    return items.map((item, idx) => ({
      path: splitPaths[idx].slice(1).join('/'),
      content: item.content,
    }))
  }
  return items.map((item) => ({
    path: normalizeStudioPath(item.path),
    content: item.content,
  }))
}

function detectEntryFile(files: StudioVirtualFile[], preferred?: string): string {
  if (preferred) {
    const normPref = normalizeStudioPath(preferred)
    if (files.some((f) => normalizeStudioPath(f.path) === normPref)) {
      return normPref
    }
  }
  const indexHtml = files.find((f) => normalizeStudioPath(f.path).toLowerCase() === 'index.html')
  if (indexHtml) return normalizeStudioPath(indexHtml.path)

  const anyHtml = files.find((f) => f.kind === 'html')
  if (anyHtml) return normalizeStudioPath(anyHtml.path)

  const appVue = files.find((f) => /(?:^|\/)app\.vue$/i.test(normalizeStudioPath(f.path)))
  if (appVue) return normalizeStudioPath(appVue.path)

  const anyVue = files.find((f) => f.kind === 'vue')
  if (anyVue) return normalizeStudioPath(anyVue.path)

  return files[0] ? normalizeStudioPath(files[0].path) : 'index.html'
}

export const useUiStudioStore = defineStore('uiStudio', () => {
  const initialized = ref<boolean>(false)
  const projectTitle = ref<string>('UI Studio 工作区')
  const entryFile = ref<string>('index.html')
  const activeFilePath = ref<string>('index.html')
  const files = ref<StudioVirtualFile[]>([])
  const overrideRules = ref<StudioStyleOverrideRule[]>([])
  const committedOverrides = ref<StudioStyleOverrideRule[]>([])
  const cdnMappings = ref<Record<string, string>>({})

  const dependencies = ref<StudioDependencyItem[]>([])
  const compiledSrcdoc = ref<string>('')
  const compileError = ref<string | null>(null)
  const runtimeError = ref<string | null>(null)
  const compileRevision = ref<number>(0)
  // 仅在 srcdoc 内容真正重建时递增，供画布 iframe 安全 remount 避免白屏/旧模板残影（不干扰盒模型零重载调参）
  const srcdocRevision = ref<number>(0)
  const bridgeToken = ref<string>(createStudioBridgeToken())
  const hostIsDark = ref<boolean>(true)

  const interactionMode = ref<CanvasInteractionMode>('inspect')
  const viewportPreset = ref<ViewportPreset>('desktop')
  const positionMode = ref<PositionControlMode>('flow')
  const selectedElement = ref<SelectedElementContext | null>(null)
  const hoveredSelector = ref<string>('')

  const snapshots = ref<StudioSnapshot[]>([])
  const snapshotIndex = ref<number>(-1)
  const messages = ref<StudioAgentMessage[]>([])
  const statusAnnouncement = ref<string>('')
  const discoveredScenes = ref<StudioSceneItem[]>([])
  const activeSceneId = ref<string | null>(null)
  const mockApiNotice = ref<string | null>(null)

  const runtimeApiTraces = ref<ElementApiCallItem[]>([])
  const isProbingElementApi = ref<boolean>(false)
  let signalNonce = 0
  const liveTextDraftSignal = ref<{
    nonce: number
    selector: string
    xcNodeId?: string
    text: string
  } | null>(null)
  const probeApiSignal = ref<{
    nonce: number
    selector: string
    xcNodeId?: string
  } | null>(null)

  const selectedElementApiCalls = computed<ElementApiCallItem[]>(() => {
    const sel = selectedElement.value
    if (!sel) return []
    const staticCalls = analyzeElementApiCalls(sel, files.value)
    const curNodeId = sel.xcNodeId || ''
    const curSelector = sel.selector || ''
    const curId = sel.idAttr || ''
    const ancestorIds = new Set(sel.ancestorInteractiveIds || [])
    if (curId) ancestorIds.add(curId)

    const matchedRuntime = runtimeApiTraces.value.filter((item) => {
      if (item.xcNodeId && curNodeId && item.xcNodeId === curNodeId) return true
      if (item.selector && curSelector && item.selector === curSelector) return true
      if (item.selector && item.selector.startsWith('#') && ancestorIds.has(item.selector.slice(1))) {
        return true
      }
      return false
    })

    const merged = new Map<string, ElementApiCallItem>()
    for (const st of staticCalls) {
      merged.set(`${st.method}@@${st.url}`, st)
    }
    for (const rt of matchedRuntime) {
      const key = `${rt.method}@@${rt.url}`
      const existing = merged.get(key)
      if (existing) {
        merged.set(key, {
          ...existing,
          source: 'both',
          triggerEvent: rt.triggerEvent || existing.triggerEvent,
          detail: rt.detail || existing.detail,
        })
      } else {
        merged.set(key, rt)
      }
    }
    return Array.from(merged.values())
  })

  const allScenes = computed<StudioSceneItem[]>(() => {
    const htmlFiles = files.value.filter((f) => f.kind === 'html')
    const fileScenes: StudioSceneItem[] =
      htmlFiles.length > 1
        ? htmlFiles.map((f) => {
            const normPath = normalizeStudioPath(f.path)
            return {
              id: `scene-file-${normPath}`,
              kind: 'page',
              subKind: 'file',
              label: `HTML 页面：${normPath}`,
              selector: 'body',
              filePath: normPath,
              isDefaultVisible: normPath === normalizeStudioPath(entryFile.value),
            }
          })
        : []
    return [...fileScenes, ...discoveredScenes.value]
  })

  const activeScene = computed<StudioSceneItem | null>(() => {
    if (!activeSceneId.value) return null
    return allScenes.value.find((s) => s.id === activeSceneId.value) ?? null
  })

  const overridesCssText = computed<string>(() =>
    compileOverrideRulesToCss(overrideRules.value, { important: true }),
  )

  const activeFile = computed<StudioVirtualFile | null>(() => {
    const norm = normalizeStudioPath(activeFilePath.value)
    return files.value.find((f) => normalizeStudioPath(f.path) === norm) ?? files.value[0] ?? null
  })

  const canUndo = computed<boolean>(() => snapshotIndex.value > 0)
  const canRedo = computed<boolean>(
    () => snapshotIndex.value >= 0 && snapshotIndex.value < snapshots.value.length - 1,
  )

  const missingDependenciesCount = computed<number>(
    () => dependencies.value.filter((d) => d.status === 'missing_external').length,
  )

  // 监听编译产物与覆盖样式变化，同步递增版本号供画布与测试感知
  watch(
    [compiledSrcdoc, overridesCssText],
    () => {
      compileRevision.value += 1
    },
    { flush: 'sync' },
  )

  let saveTimer: ReturnType<typeof setTimeout> | null = null

  function schedulePersist() {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      void persistNow()
    }, 180)
  }

  async function persistNow(): Promise<void> {
    const payload: StudioPersistedState = {
      id: STUDIO_PERSIST_ID,
      projectTitle: projectTitle.value,
      entryFile: entryFile.value,
      files: files.value,
      overrideRules: committedOverrides.value,
      cdnMappings: cdnMappings.value,
      snapshots: snapshots.value,
      snapshotIndex: snapshotIndex.value,
      messages: messages.value,
      updatedAt: Date.now(),
    }
    await idbSaveStudioState(payload)
  }

  function pushSnapshot(params: {
    source: StudioSnapshot['source']
    summary: string
    targetSelector?: string
    operations: UiPatchOperation[]
    filesBefore: Record<string, string>
    filesAfter: Record<string, string>
    overridesBefore: StudioStyleOverrideRule[]
    overridesAfter: StudioStyleOverrideRule[]
  }): StudioSnapshot {
    const snap: StudioSnapshot = {
      id: createUid('snap'),
      timestamp: Date.now(),
      source: params.source,
      summary: params.summary,
      targetSelector: params.targetSelector,
      operations: params.operations,
      filesBefore: params.filesBefore,
      filesAfter: params.filesAfter,
      overridesBefore: cloneOverrides(params.overridesBefore),
      overridesAfter: cloneOverrides(params.overridesAfter),
    }

    // 处于历史中间点时提交新修改，截断未来 redo 分支
    const baseList =
      snapshotIndex.value >= 0 && snapshotIndex.value < snapshots.value.length - 1
        ? snapshots.value.slice(0, snapshotIndex.value + 1)
        : [...snapshots.value]

    // 大工程（>500KB）自动收紧快照上限至 12 步，避免多步历史拷贝导致 IndexedDB 膨胀
    const totalChars = files.value.reduce((acc, f) => acc + (f.content?.length || 0), 0)
    const snapshotCap = totalChars > 500_000 ? 12 : MAX_SNAPSHOTS

    baseList.push(snap)
    while (baseList.length > snapshotCap) {
      baseList.shift()
    }

    snapshots.value = baseList
    snapshotIndex.value = baseList.length - 1
    committedOverrides.value = cloneOverrides(params.overridesAfter)
    return snap
  }

  function announce(text: string): void {
    statusAnnouncement.value = text
  }

  async function recompile(options?: { isDark?: boolean; regenerateToken?: boolean }): Promise<void> {
    if (typeof options?.isDark === 'boolean') {
      hostIsDark.value = options.isDark
    }
    if (options?.regenerateToken) {
      bridgeToken.value = createStudioBridgeToken()
    }

    const res = await compileStudioProject({
      files: files.value,
      entryFile: entryFile.value,
      bridgeToken: bridgeToken.value,
      overrideRules: overrideRules.value,
      cdnMappings: cdnMappings.value,
      isDark: hostIsDark.value,
    })

    compiledSrcdoc.value = res.srcdoc
    srcdocRevision.value += 1
    dependencies.value = res.dependencies
    compileError.value = res.compileError
    runtimeError.value = null
    discoveredScenes.value = []
    mockApiNotice.value = null
  }

  async function initStudio(options?: { isDark?: boolean; force?: boolean }): Promise<void> {
    if (typeof options?.isDark === 'boolean') {
      hostIsDark.value = options.isDark
    }
    if (initialized.value && !options?.force && files.value.length > 0) {
      return
    }

    const saved = await idbGetStudioState(STUDIO_PERSIST_ID)
    if (saved && Array.isArray(saved.files) && saved.files.length > 0) {
      projectTitle.value = saved.projectTitle || 'UI Studio 工作区'
      entryFile.value = detectEntryFile(saved.files, saved.entryFile)
      activeFilePath.value = entryFile.value
      files.value = saved.files.map((f) => ({
        ...f,
        path: normalizeStudioPath(f.path),
        kind: inferStudioFileKind(f.path),
      }))
      overrideRules.value = cloneOverrides(saved.overrideRules || [])
      committedOverrides.value = cloneOverrides(saved.overrideRules || [])
      cdnMappings.value = { ...(saved.cdnMappings || {}) }
      snapshots.value = Array.isArray(saved.snapshots) ? saved.snapshots.slice(-MAX_SNAPSHOTS) : []
      snapshotIndex.value =
        snapshots.value.length > 0
          ? Math.min(Math.max(0, saved.snapshotIndex ?? snapshots.value.length - 1), snapshots.value.length - 1)
          : -1
      messages.value = Array.isArray(saved.messages) ? saved.messages : []

      if (snapshots.value.length === 0) {
        const fileRec = filesToRecord(files.value)
        pushSnapshot({
          source: 'init',
          summary: `恢复工作区：${projectTitle.value}`,
          operations: [],
          filesBefore: fileRec,
          filesAfter: fileRec,
          overridesBefore: [],
          overridesAfter: overrideRules.value,
        })
      }

      initialized.value = true
      await recompile()
      announce(`已恢复上次项目：${projectTitle.value}`)
      return
    }

    initialized.value = true
    await loadTemplate('saas-landing', { isDark: hostIsDark.value })
  }

  async function loadTemplate(
    templateId: StudioTemplateId,
    options?: { isDark?: boolean },
  ): Promise<void> {
    const tpl = getStudioTemplateById(templateId)
    const clonedFiles = cloneTemplateFiles(tpl.id)
    const fileRec = filesToRecord(clonedFiles)

    projectTitle.value = tpl.name
    entryFile.value = tpl.entryFile
    activeFilePath.value = tpl.entryFile
    files.value = clonedFiles
    overrideRules.value = []
    committedOverrides.value = []
    cdnMappings.value = {}
    selectedElement.value = null
    hoveredSelector.value = ''
    runtimeError.value = null
    discoveredScenes.value = []
    activeSceneId.value = null
    mockApiNotice.value = null
    runtimeApiTraces.value = []
    isProbingElementApi.value = false
    messages.value = []
    snapshots.value = []
    snapshotIndex.value = -1

    pushSnapshot({
      source: 'init',
      summary: `加载模板：${tpl.name}`,
      operations: [],
      filesBefore: fileRec,
      filesAfter: fileRec,
      overridesBefore: [],
      overridesAfter: [],
    })

    initialized.value = true
    await recompile({ isDark: options?.isDark })
    schedulePersist()
    announce(`已加载模板：${tpl.name}`)
  }

  async function importFiles(
    incoming: Array<{ path: string; content: string }>,
    options?: { projectTitle?: string; entryFile?: string },
  ): Promise<void> {
    if (!incoming || incoming.length === 0) return

    const stripped = stripCommonRootFolder(incoming)
    const now = Date.now()
    const dedupMap = new Map<string, StudioVirtualFile>()

    for (const item of stripped) {
      const path = normalizeStudioPath(item.path)
      dedupMap.set(path, {
        path,
        content: item.content ?? '',
        kind: inferStudioFileKind(path),
        updatedAt: now,
      })
    }

    const nextFiles = Array.from(dedupMap.values())
    const nextEntry = detectEntryFile(nextFiles, options?.entryFile)
    const fileRec = filesToRecord(nextFiles)

    projectTitle.value = options?.projectTitle?.trim() || `导入工程 (${nextFiles.length} 个文件)`
    entryFile.value = nextEntry
    activeFilePath.value = nextEntry
    files.value = nextFiles
    overrideRules.value = []
    committedOverrides.value = []
    selectedElement.value = null
    hoveredSelector.value = ''
    runtimeError.value = null
    discoveredScenes.value = []
    activeSceneId.value = null
    mockApiNotice.value = null
    runtimeApiTraces.value = []
    isProbingElementApi.value = false
    messages.value = []
    snapshots.value = []
    snapshotIndex.value = -1

    pushSnapshot({
      source: 'import',
      summary: `导入 ${nextFiles.length} 个源码文件`,
      operations: [],
      filesBefore: fileRec,
      filesAfter: fileRec,
      overridesBefore: [],
      overridesAfter: [],
    })

    initialized.value = true
    await recompile()
    schedulePersist()
    announce(`已导入 ${nextFiles.length} 个文件，入口为 ${nextEntry}`)
  }

  async function loadFromChatArtifact(
    code: string,
    lang = 'html',
    title = '对话导入页面',
  ): Promise<void> {
    const cleanCode = code ?? ''
    const lowerLang = (lang || 'html').toLowerCase().trim()
    const cleanTitle = (title || '对话导入页面').trim()
    const now = Date.now()

    let nextFiles: StudioVirtualFile[] = []
    let nextEntry = 'index.html'

    if (lowerLang === 'vue') {
      nextEntry = 'app.vue'
      nextFiles = [
        {
          path: 'app.vue',
          content: cleanCode,
          kind: 'vue',
          updatedAt: now,
        },
      ]
    } else if (lowerLang === 'css') {
      nextFiles = [
        {
          path: 'index.html',
          content: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${cleanTitle}</title>
  <link rel="stylesheet" href="styles/main.css" />
</head>
<body>
  <main id="preview-root" class="preview-root">
    <section class="card">
      <h1>${cleanTitle}</h1>
      <p>从对话导入的样式表预览容器</p>
      <button type="button" class="btn">示例交互按钮</button>
    </section>
  </main>
</body>
</html>
`,
          kind: 'html',
          updatedAt: now,
        },
        {
          path: 'styles/main.css',
          content: cleanCode,
          kind: 'css',
          updatedAt: now,
        },
      ]
    } else if (lowerLang === 'js' || lowerLang === 'javascript') {
      nextFiles = [
        {
          path: 'index.html',
          content: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${cleanTitle}</title>
</head>
<body>
  <div id="app"></div>
  <script src="scripts/app.js" defer></script>
</body>
</html>
`,
          kind: 'html',
          updatedAt: now,
        },
        {
          path: 'scripts/app.js',
          content: cleanCode,
          kind: 'js',
          updatedAt: now,
        },
      ]
    } else if (lowerLang === 'svg') {
      nextFiles = [
        {
          path: 'index.html',
          content: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${cleanTitle}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f172a; }
    .svg-stage { padding: 24px; }
  </style>
</head>
<body>
  <main id="svg-stage" class="svg-stage">
    ${cleanCode}
  </main>
</body>
</html>
`,
          kind: 'html',
          updatedAt: now,
        },
      ]
    } else {
      const isFullHtml = /<!doctype|<html\b/i.test(cleanCode)
      const htmlDoc = isFullHtml
        ? cleanCode
        : `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${cleanTitle}</title>
  <style>
    body {
      margin: 0;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: #0f172a;
      color: #f8fafc;
    }
  </style>
</head>
<body>
${cleanCode}
</body>
</html>
`
      nextFiles = [
        {
          path: 'index.html',
          content: htmlDoc,
          kind: 'html',
          updatedAt: now,
        },
      ]
    }

    const fileRec = filesToRecord(nextFiles)
    projectTitle.value = cleanTitle
    entryFile.value = nextEntry
    activeFilePath.value = nextEntry
    files.value = nextFiles
    overrideRules.value = []
    committedOverrides.value = []
    cdnMappings.value = {}
    selectedElement.value = null
    hoveredSelector.value = ''
    runtimeError.value = null
    discoveredScenes.value = []
    activeSceneId.value = null
    mockApiNotice.value = null
    runtimeApiTraces.value = []
    isProbingElementApi.value = false
    messages.value = []
    snapshots.value = []
    snapshotIndex.value = -1

    pushSnapshot({
      source: 'import',
      summary: `从对话导入：${cleanTitle}`,
      operations: [],
      filesBefore: fileRec,
      filesAfter: fileRec,
      overridesBefore: [],
      overridesAfter: [],
    })

    initialized.value = true
    await recompile()
    schedulePersist()
    announce(`已从对话工作区导入：${cleanTitle}`)
  }

  async function updateFileContent(
    path: string,
    content: string,
    options?: { recordSnapshot?: boolean; summary?: string },
  ): Promise<void> {
    const normPath = normalizeStudioPath(path)
    const filesBefore = filesToRecord(files.value)
    const now = Date.now()
    const idx = files.value.findIndex((f) => normalizeStudioPath(f.path) === normPath)

    const nextFiles = files.value.map((f) => ({ ...f }))
    if (idx >= 0) {
      nextFiles[idx].content = content
      nextFiles[idx].updatedAt = now
    } else {
      nextFiles.push({
        path: normPath,
        content,
        kind: inferStudioFileKind(normPath),
        updatedAt: now,
      })
    }

    files.value = nextFiles
    const filesAfter = filesToRecord(nextFiles)

    if (options?.recordSnapshot !== false) {
      pushSnapshot({
        source: 'manual',
        summary: options?.summary || `编辑源码：${normPath}`,
        operations: [],
        filesBefore,
        filesAfter,
        overridesBefore: committedOverrides.value,
        overridesAfter: overrideRules.value,
      })
    }

    await recompile()
    schedulePersist()
  }

  async function mapDependencyToCdn(specifier: string, cdnUrl: string): Promise<void> {
    const cleanSpec = (specifier || '').trim()
    if (!cleanSpec) return
    const nextMap = { ...cdnMappings.value }
    const cleanUrl = (cdnUrl || '').trim()

    if (cleanUrl) {
      nextMap[cleanSpec] = cleanUrl
    } else {
      delete nextMap[cleanSpec]
    }
    cdnMappings.value = nextMap

    await recompile()
    schedulePersist()
    announce(cleanUrl ? `已映射依赖 ${cleanSpec} 至 CDN` : `已移除依赖 ${cleanSpec} 的 CDN 映射`)
  }

  function setSelectedElement(element: SelectedElementContext | null): void {
    selectedElement.value = element
  }

  function setHoveredSelector(selector: string): void {
    hoveredSelector.value = selector
  }

  function setInteractionMode(mode: CanvasInteractionMode): void {
    interactionMode.value = mode
    announce(mode === 'inspect' ? '已切换至元素拾取模式' : '已切换至浏览交互模式')
  }

  function setViewportPreset(preset: ViewportPreset): void {
    viewportPreset.value = preset
    const labels: Record<ViewportPreset, string> = {
      desktop: '桌面 1280px',
      tablet: '平板 768px',
      mobile: '手机 375px',
    }
    announce(`已切换画布视口：${labels[preset]}`)
  }

  function setPositionMode(mode: PositionControlMode): void {
    positionMode.value = mode
    announce(mode === 'flow' ? '已切换至流式盒模型模式' : '已切换至自由位移模式')
  }

  function setActiveFile(path: string): void {
    activeFilePath.value = normalizeStudioPath(path)
  }

  async function setEntryFile(path: string): Promise<void> {
    entryFile.value = normalizeStudioPath(path)
    await recompile()
    schedulePersist()
  }

  function setHostTheme(isDark: boolean): void {
    hostIsDark.value = isDark
  }

  function setRuntimeError(message: string | null): void {
    runtimeError.value = message
  }

  function setDiscoveredScenes(items: StudioSceneItem[]): void {
    discoveredScenes.value = Array.isArray(items) ? items : []
    if (activeSceneId.value) {
      const stillExists = allScenes.value.some((s) => s.id === activeSceneId.value)
      if (!stillExists) {
        activeSceneId.value = null
      }
    }
  }

  function setActiveSceneId(sceneId: string | null): void {
    activeSceneId.value = sceneId
  }

  function setMockApiNotice(message: string | null): void {
    mockApiNotice.value = message
  }

  function recordRuntimeApiTrace(payload: {
    method: string
    url: string
    trigger?: string
    xcNodeId?: string
    selector?: string
    elementLabel?: string
  }): void {
    const cleanUrl = String(payload.url || '').trim()
    if (!cleanUrl) return
    const cleanMethod = String(payload.method || 'GET').toUpperCase()
    const targetXcNode = payload.xcNodeId || selectedElement.value?.xcNodeId
    const targetSelector = payload.selector || selectedElement.value?.selector
    const traceItem: ElementApiCallItem = {
      id: `rt-${cleanMethod}-${cleanUrl}-${targetXcNode || targetSelector || 'global'}`,
      method: cleanMethod,
      url: cleanUrl,
      source: 'runtime',
      triggerEvent: payload.trigger || 'runtime',
      handlerName: payload.elementLabel,
      xcNodeId: targetXcNode,
      selector: targetSelector,
      detail: '运行时真实捕获请求',
    }
    const existingIdx = runtimeApiTraces.value.findIndex(
      (item) =>
        item.method === traceItem.method &&
        item.url === traceItem.url &&
        item.xcNodeId === traceItem.xcNodeId &&
        item.selector === traceItem.selector,
    )
    if (existingIdx >= 0) {
      const next = [...runtimeApiTraces.value]
      next[existingIdx] = { ...next[existingIdx], ...traceItem }
      runtimeApiTraces.value = next
    } else {
      runtimeApiTraces.value = [...runtimeApiTraces.value, traceItem]
    }
  }

  function requestProbeSelectedElementApi(): void {
    const sel = selectedElement.value
    if (!sel || isProbingElementApi.value) return
    isProbingElementApi.value = true
    probeApiSignal.value = {
      nonce: ++signalNonce,
      selector: sel.selector,
      xcNodeId: sel.xcNodeId,
    }
  }

  function finishProbeElementApi(): void {
    isProbingElementApi.value = false
  }

  function previewElementTextLive(payload: {
    selector: string
    xcNodeId?: string
    text: string
  }): void {
    const selector = (payload.selector || '').trim()
    if (!selector) return
    const nextText = String(payload.text ?? '')
    liveTextDraftSignal.value = {
      nonce: ++signalNonce,
      selector,
      xcNodeId: payload.xcNodeId,
      text: nextText,
    }
    if (selectedElement.value && selectedElement.value.selector === selector) {
      selectedElement.value = {
        ...selectedElement.value,
        fullText: nextText,
        textPreview: nextText.replace(/\s+/g, ' ').trim().slice(0, 120),
      }
    }
  }

  async function applyManualTextChange(payload: {
    selector: string
    xcNodeId?: string
    text: string
    summary?: string
  }): Promise<{ ok: boolean; error?: string }> {
    const selector = (payload.selector || '').trim()
    if (!selector) {
      return { ok: false, error: '缺少目标元素选择器' }
    }
    const nextText = String(payload.text ?? '')
    const baseFiles = files.value.map((f) => ({ ...f }))
    const baseOverrides = cloneOverrides(committedOverrides.value)
    const filesBefore = filesToRecord(baseFiles)

    const op: UiPatchOperation = {
      op: 'update_text',
      selector,
      xcNodeId: payload.xcNodeId,
      text: nextText,
    }
    const res = applyUiPatchOperationsToVfs(baseFiles, baseOverrides, [op])
    if (!res.ok) {
      const errMsg = res.error || '未能在 HTML 中定位可编辑节点文字'
      announce(errMsg)
      return { ok: false, error: errMsg }
    }

    const filesAfter = filesToRecord(res.files)
    files.value = res.files
    overrideRules.value = res.overrideRules

    pushSnapshot({
      source: 'manual',
      summary: payload.summary || `修改元素文字：${selector}`,
      targetSelector: selector,
      operations: [op],
      filesBefore,
      filesAfter,
      overridesBefore: baseOverrides,
      overridesAfter: res.overrideRules,
    })

    if (selectedElement.value && selectedElement.value.selector === selector) {
      selectedElement.value = {
        ...selectedElement.value,
        fullText: nextText,
        textPreview: nextText.replace(/\s+/g, ' ').trim().slice(0, 120),
      }
    }

    await recompile()
    schedulePersist()
    announce(`已保存元素文字：${selector}`)
    return { ok: true }
  }

  async function selectScene(sceneId: string | null): Promise<void> {
    if (!sceneId) {
      activeSceneId.value = null
      announce('已恢复默认初始视图')
      return
    }
    const target = allScenes.value.find((s) => s.id === sceneId)
    if (!target) return
    if (target.subKind === 'file' && target.filePath) {
      activeSceneId.value = target.id
      if (normalizeStudioPath(entryFile.value) !== normalizeStudioPath(target.filePath)) {
        await setEntryFile(target.filePath)
      }
      announce(`已切换至入口文件：${target.filePath}`)
      return
    }
    activeSceneId.value = target.id
    announce(`已切换预览视图：${target.label}`)
  }

  /**
   * 应用可视化盒模型/样式手动调整
   * - recordSnapshot=false：拖动连续调节期间仅更新 overrideRules 触发热注入，不生成历史快照
   * - recordSnapshot=true（默认）：提交原子快照（before 取自拖动开始前的 committedOverrides）
   */
  function applyManualStyleChange(payload: ManualStyleChangePayload): void {
    const selector = (payload.selector || '').trim()
    if (!selector) return

    const media = payload.media?.trim() || undefined
    const key = `${selector}@@${media || ''}`
    const nextRules = cloneOverrides(overrideRules.value)
    let targetRule = nextRules.find((r) => r.key === key)

    if (!targetRule) {
      targetRule = {
        key,
        selector,
        xcNodeId: payload.xcNodeId,
        media,
        styles: {},
      }
      nextRules.push(targetRule)
    } else if (payload.xcNodeId && !targetRule.xcNodeId) {
      targetRule.xcNodeId = payload.xcNodeId
    }

    for (const [rawProp, rawVal] of Object.entries(payload.styles || {})) {
      const prop = normalizeCssPropertyName(rawProp)
      if (!prop) continue
      const val = String(rawVal ?? '').trim()
      if (val === '') {
        delete targetRule.styles[prop]
      } else {
        targetRule.styles[prop] = val
      }
    }

    const cleanedRules = nextRules.filter((r) => Object.keys(r.styles).length > 0)
    overrideRules.value = cleanedRules

    if (payload.recordSnapshot === false) {
      return
    }

    const fileRec = filesToRecord(files.value)
    const opStyles: Record<string, string> = {}
    for (const [k, v] of Object.entries(payload.styles || {})) {
      const prop = normalizeCssPropertyName(k)
      if (prop) opStyles[prop] = String(v ?? '')
    }

    pushSnapshot({
      source: 'manual',
      summary: payload.summary || `手动微调样式：${selector}`,
      targetSelector: selector,
      operations: [
        {
          op: 'set_style',
          selector,
          xcNodeId: payload.xcNodeId,
          media,
          styles: opStyles,
        },
      ],
      filesBefore: fileRec,
      filesAfter: fileRec,
      overridesBefore: committedOverrides.value,
      overridesAfter: cleanedRules,
    })

    schedulePersist()
  }

  /**
   * 校验并应用结构化 Patch Bundle，同时写入快照栈与重新编译预览
   */
  async function applyPatchBundle(
    bundle: UiPatchBundle,
    source: 'ai' | 'manual' = 'ai',
    targetSelector?: string,
  ): Promise<{ ok: boolean; snapshotId?: string; error?: string }> {
    const baseFiles = files.value.map((f) => ({ ...f }))
    const baseOverrides = cloneOverrides(committedOverrides.value)

    const result = applyUiPatchOperationsToVfs(baseFiles, baseOverrides, bundle.operations)
    if (!result.ok) {
      return { ok: false, error: result.error || '补丁应用失败' }
    }

    const filesBefore = filesToRecord(baseFiles)
    const filesAfter = filesToRecord(result.files)

    files.value = result.files
    overrideRules.value = result.overrideRules

    const snap = pushSnapshot({
      source,
      summary: bundle.summary || '应用 AI UI 补丁',
      targetSelector,
      operations: bundle.operations,
      filesBefore,
      filesAfter,
      overridesBefore: baseOverrides,
      overridesAfter: result.overrideRules,
    })

    await recompile()
    schedulePersist()
    announce(`已应用修改：${snap.summary}`)
    return { ok: true, snapshotId: snap.id }
  }

  async function restoreSnapshotAt(index: number, actionLabel: string): Promise<boolean> {
    if (index < 0 || index >= snapshots.value.length) return false
    const snap = snapshots.value[index]

    snapshotIndex.value = index
    files.value = recordToFiles(snap.filesAfter)
    overrideRules.value = cloneOverrides(snap.overridesAfter)
    committedOverrides.value = cloneOverrides(snap.overridesAfter)
    entryFile.value = detectEntryFile(files.value, entryFile.value)

    await recompile()
    schedulePersist()
    announce(`${actionLabel}：${snap.summary}`)
    return true
  }

  async function undo(): Promise<boolean> {
    if (!canUndo.value) return false
    return restoreSnapshotAt(snapshotIndex.value - 1, '已撤销至')
  }

  async function redo(): Promise<boolean> {
    if (!canRedo.value) return false
    return restoreSnapshotAt(snapshotIndex.value + 1, '已重做至')
  }

  async function jumpToSnapshot(target: string | number): Promise<boolean> {
    const idx =
      typeof target === 'number'
        ? target
        : snapshots.value.findIndex((s) => s.id === target)
    if (idx < 0 || idx >= snapshots.value.length) return false
    return restoreSnapshotAt(idx, '已回跳至历史快照')
  }

  async function exportSingleHtml(): Promise<string> {
    return stripStudioArtifactsAndBuildCleanHtml(
      files.value,
      entryFile.value,
      overrideRules.value,
      cdnMappings.value,
    )
  }

  function exportCleanFiles(): StudioVirtualFile[] {
    return buildCleanExportFiles(files.value, overrideRules.value)
  }

  function appendAgentMessage(msg: StudioAgentMessage): void {
    messages.value = [...messages.value, msg]
    schedulePersist()
  }

  function updateAgentMessage(id: string, patch: Partial<StudioAgentMessage>): void {
    const idx = messages.value.findIndex((m) => m.id === id)
    if (idx < 0) return
    const next = [...messages.value]
    next[idx] = { ...next[idx], ...patch }
    messages.value = next
    schedulePersist()
  }

  function clearAgentHistory(): void {
    messages.value = []
    schedulePersist()
    announce('已清空 AI 改造对话记录')
  }

  return {
    initialized,
    projectTitle,
    entryFile,
    activeFilePath,
    activeFile,
    files,
    overrideRules,
    overridesCssText,
    cdnMappings,
    dependencies,
    missingDependenciesCount,
    compiledSrcdoc,
    compileError,
    runtimeError,
    compileRevision,
    srcdocRevision,
    bridgeToken,
    hostIsDark,
    interactionMode,
    viewportPreset,
    positionMode,
    selectedElement,
    hoveredSelector,
    snapshots,
    snapshotIndex,
    canUndo,
    canRedo,
    messages,
    statusAnnouncement,
    discoveredScenes,
    allScenes,
    activeSceneId,
    activeScene,
    mockApiNotice,
    runtimeApiTraces,
    isProbingElementApi,
    liveTextDraftSignal,
    probeApiSignal,
    selectedElementApiCalls,

    initStudio,
    loadTemplate,
    importFiles,
    loadFromChatArtifact,
    updateFileContent,
    mapDependencyToCdn,
    setSelectedElement,
    setHoveredSelector,
    setInteractionMode,
    setViewportPreset,
    setPositionMode,
    setActiveFile,
    setEntryFile,
    setHostTheme,
    setRuntimeError,
    setDiscoveredScenes,
    setActiveSceneId,
    setMockApiNotice,
    recordRuntimeApiTrace,
    requestProbeSelectedElementApi,
    finishProbeElementApi,
    previewElementTextLive,
    applyManualTextChange,
    selectScene,
    applyManualStyleChange,
    applyPatchBundle,
    undo,
    redo,
    jumpToSnapshot,
    exportSingleHtml,
    exportCleanFiles,
    appendAgentMessage,
    updateAgentMessage,
    clearAgentHistory,
    announce,
    recompile,
  }
})
