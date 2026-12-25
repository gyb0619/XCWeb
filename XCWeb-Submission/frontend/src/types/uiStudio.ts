/**
 * XCWeb UI Studio 核心类型契约
 * 严格遵循无外部运行依赖、纯 TypeScript 类型定义规范
 */

export type StudioWorkspaceMode = 'chat' | 'ui-studio'

export type StudioFileKind = 'html' | 'css' | 'js' | 'vue' | 'json' | 'asset' | 'other'

export interface StudioVirtualFile {
  path: string
  content: string
  kind: StudioFileKind
  updatedAt: number
}

export type DependencyStatus =
  | 'resolved_local'
  | 'resolved_cdn'
  | 'compiled_sfc'
  | 'missing_external'

export interface StudioDependencyItem {
  id: string
  rawSpecifier: string
  sourceFile: string
  kind: 'stylesheet' | 'script' | 'esm' | 'vue-sfc' | 'asset'
  status: DependencyStatus
  resolvedTarget?: string
  cdnUrl?: string
  message?: string
}

export interface BoxSides {
  top: string
  right: string
  bottom: string
  left: string
}

export interface SelectedElementContext {
  xcNodeId: string
  selector: string
  tagName: string
  idAttr: string
  classList: string[]
  textPreview: string
  fullText?: string
  hasChildElements?: boolean
  isTextEditable?: boolean
  inlineHandlers?: Record<string, string>
  formAction?: string
  formMethod?: string
  ancestorInteractiveIds?: string[]
  outerHTML: string
  rect: {
    width: number
    height: number
    top: number
    left: number
  }
  computedStyles: Record<string, string>
  boxModel: {
    margin: BoxSides
    border: BoxSides
    padding: BoxSides
    width: string
    height: string
    boxSizing: string
  }
  parentLayout: {
    tagName: string
    display: string
    flexDirection: string
    justifyContent: string
    alignItems: string
    gap: string
    gridTemplateColumns: string
  }
}

export type UiPatchOperation =
  | {
      op: 'set_style'
      selector: string
      xcNodeId?: string
      media?: string
      styles: Record<string, string>
    }
  | {
      op: 'set_attr'
      selector: string
      xcNodeId?: string
      attr: string
      value: string | null
    }
  | {
      op: 'toggle_class'
      selector: string
      xcNodeId?: string
      addClasses?: string[]
      removeClasses?: string[]
    }
  | {
      op: 'update_text'
      selector: string
      xcNodeId?: string
      text: string
    }
  | {
      op: 'replace_fragment'
      selector: string
      xcNodeId?: string
      html: string
    }
  | {
      op: 'append_css'
      cssText: string
    }

export interface UiPatchBundle {
  summary: string
  operations: UiPatchOperation[]
}

export interface StudioStyleOverrideRule {
  key: string
  selector: string
  xcNodeId?: string
  media?: string
  styles: Record<string, string>
}

export interface StudioSnapshot {
  id: string
  timestamp: number
  source: 'init' | 'manual' | 'ai' | 'import'
  summary: string
  targetSelector?: string
  operations: UiPatchOperation[]
  filesBefore: Record<string, string>
  filesAfter: Record<string, string>
  overridesBefore: StudioStyleOverrideRule[]
  overridesAfter: StudioStyleOverrideRule[]
}

export interface StudioAgentMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  thinkingContent?: string
  isThinking?: boolean
  isStreaming?: boolean
  targetSelector?: string
  patchBundle?: UiPatchBundle | null
  patchStatus?: 'pending' | 'applied' | 'failed' | 'reverted'
  patchError?: string
  snapshotId?: string
  createdAt: number
}

export type ViewportPreset = 'desktop' | 'tablet' | 'mobile'

export type CanvasInteractionMode = 'inspect' | 'preview'

export type PositionControlMode = 'flow' | 'offset'

export type StudioTemplateId = 'saas-landing' | 'metrics-dashboard' | 'vue-pricing-card'

export type StudioSceneKind = 'page' | 'modal'

export type StudioSceneSubKind =
  | 'view'
  | 'pane'
  | 'slide'
  | 'file'
  | 'modal'
  | 'drawer'
  | 'dialog'

export interface StudioSceneItem {
  id: string
  kind: StudioSceneKind
  subKind: StudioSceneSubKind
  label: string
  selector: string
  elementId?: string
  parentViewId?: string
  dataViewValue?: string
  navKey?: string
  filePath?: string
  isDefaultVisible?: boolean
}

export interface ElementApiCallItem {
  id: string
  method: string
  url: string
  source: 'static' | 'runtime' | 'both'
  handlerName?: string
  sourceFile?: string
  lineNumber?: number
  snippet?: string
  triggerEvent?: string
  xcNodeId?: string
  selector?: string
  detail?: string
}

export interface StudioTemplatePreset {
  id: StudioTemplateId
  name: string
  description: string
  entryFile: string
  files: StudioVirtualFile[]
}

export interface StudioPersistedState {
  id: string
  projectTitle: string
  entryFile: string
  files: StudioVirtualFile[]
  overrideRules: StudioStyleOverrideRule[]
  cdnMappings: Record<string, string>
  snapshots: StudioSnapshot[]
  snapshotIndex: number
  messages: StudioAgentMessage[]
  updatedAt: number
}
