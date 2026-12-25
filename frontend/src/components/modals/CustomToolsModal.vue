<script setup lang="ts">
import { ref, watch } from 'vue'
import { Wrench, X, Plus, Trash2, Play, Sparkles } from 'lucide-vue-next'
import { useConfigStore } from '@/stores/configStore'
import { useAuthStore } from '@/stores/authStore'
import { useBackdropClose } from '@/composables/useBackdropClose'
import { executeCustomToolInWorker } from '@/utils/sandboxWorker'

const configStore = useConfigStore()
const authStore = useAuthStore()

const name = ref<string>('')
const title = ref<string>('')
const description = ref<string>('')
const paramsHint = ref<string>('')
const handlerCode = ref<string>('')
const isPublic = ref<boolean>(false)
const testArgsJson = ref<string>('{}')
const testOutput = ref<string | null>(null)
const testDurationMs = ref<number | null>(null)
const isTesting = ref<boolean>(false)
const formError = ref<string | null>(null)
const isSaving = ref<boolean>(false)

watch(
  () => configStore.showCustomToolsModal,
  (open) => {
    if (open) {
      formError.value = null
      testOutput.value = null
      void configStore.fetchCustomTools()
    }
  },
)

function fillExampleTool() {
  name.value = 'bmi_calc'
  title.value = 'BMI 健康指数计算器'
  description.value = '根据身高(cm)和体重(kg)计算 BMI 指数并给出健康评级'
  paramsHint.value = '{"heightCm": 175, "weightKg": 68}'
  handlerCode.value = `const h = Number(args.heightCm) / 100;
const w = Number(args.weightKg);
if (!h || !w) return { error: '请提供有效身高和体重' };
const bmi = Number((w / (h * h)).toFixed(1));
const level = bmi < 18.5 ? '偏瘦' : bmi < 24 ? '正常' : bmi < 28 ? '超重' : '肥胖';
return { bmi, level };`
  testArgsJson.value = '{"heightCm": 175, "weightKg": 68}'
  testOutput.value = null
  formError.value = null
}

async function handleTestRun() {
  if (isTesting.value) return
  formError.value = null
  testOutput.value = null
  testDurationMs.value = null
  if (!handlerCode.value.trim()) {
    formError.value = '请先输入 JavaScript 执行代码'
    return
  }
  isTesting.value = true
  try {
    const args = JSON.parse(testArgsJson.value || '{}') as Record<string, unknown>
    const { output, durationMs } = await executeCustomToolInWorker(
      handlerCode.value,
      args,
      2000,
    )
    testDurationMs.value = durationMs
    testOutput.value = typeof output === 'string' ? output : JSON.stringify(output, null, 2)
  } catch (err: unknown) {
    const e = err as Error
    formError.value = `隔离沙箱试运行失败：${e?.message || '语法或参数错误'}`
  } finally {
    isTesting.value = false
  }
}

async function handleSaveTool() {
  formError.value = null
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{1,40}$/.test(name.value.trim())) {
    formError.value = '工具英文标识需为 2-41 位字母、数字或下划线（如 bmi_calc）'
    return
  }
  if (!description.value.trim() || !handlerCode.value.trim()) {
    formError.value = '请填写工具用途描述与 JavaScript 执行代码'
    return
  }
  isSaving.value = true
  try {
    await configStore.saveCustomTool({
      name: name.value.trim(),
      title: title.value.trim() || name.value.trim(),
      description: description.value.trim(),
      paramsHint: paramsHint.value.trim(),
      handlerCode: handlerCode.value,
      enabled: true,
      isPublic: isPublic.value,
    })
    name.value = ''
    title.value = ''
    description.value = ''
    paramsHint.value = ''
    handlerCode.value = ''
    isPublic.value = false
    testOutput.value = null
  } catch (err: unknown) {
    const e = err as Error
    formError.value = e?.message || '保存工具失败'
  } finally {
    isSaving.value = false
  }
}

const { onBackdropMouseDown, onBackdropClick } = useBackdropClose(() => {
  configStore.showCustomToolsModal = false
})
</script>

<template>
  <div
    v-if="configStore.showCustomToolsModal"
    class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-md"
    @mousedown="onBackdropMouseDown"
    @click="onBackdropClick"
  >
    <div
      class="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-2xl glass-modal p-6 border border-subtle space-y-5 animate-slide-up"
    >
      <!-- 顶栏 -->
      <div class="flex items-center justify-between border-b border-subtle pb-3.5">
        <div class="flex items-center gap-2.5">
          <div
            class="w-8 h-8 rounded-xl bg-cyber-cyan/15 border border-cyber-cyan/35 flex items-center justify-center text-cyber-cyan"
          >
            <Wrench class="w-4 h-4" />
          </div>
          <div>
            <h3 class="text-sm font-bold text-main">自定义工具工坊（供 AI 模型调用）</h3>
            <p class="text-[11px] text-muted">
              编写自己的工具逻辑后，模型可自动调用，也可输入 <code class="font-mono text-primary-light">@工具名</code> 手动触发（需登录正式账号保存或删除自己的工具）
            </p>
          </div>
        </div>
        <button
          type="button"
          class="p-1.5 rounded-lg text-muted hover:text-main hover:bg-elevated"
          @click="configStore.showCustomToolsModal = false"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- 新建 / 编辑工具表单 -->
      <div
        v-if="!authStore.isLoggedIn"
        class="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200"
      >
        游客仅可查看公共工具；登录正式账号后可创建个人私有或全局共享工具。
      </div>
      <div v-else class="p-4 rounded-xl bg-elevated/45 border border-subtle space-y-3 text-xs">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-main">编写新工具</span>
          <button
            type="button"
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary/15 text-primary-light border border-primary/30 hover:bg-primary/25 text-[11px]"
            @click="fillExampleTool"
          >
            <Sparkles class="w-3 h-3" />
            <span>填入示例：BMI 计算器</span>
          </button>
        </div>

        <div v-if="formError" class="p-2.5 rounded-xl bg-red-500/15 border border-red-500/35 text-red-400">
          {{ formError }}
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="space-y-1">
            <label class="text-sub font-medium">工具标识 (英文/下划线) *</label>
            <input
              v-model="name"
              type="text"
              placeholder="例如：bmi_calc"
              class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main font-mono focus:outline-none focus:border-primary/60"
            />
          </div>
          <div class="space-y-1">
            <label class="text-sub font-medium">显示名称</label>
            <input
              v-model="title"
              type="text"
              placeholder="例如：BMI 健康指数计算器"
              class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main focus:outline-none focus:border-primary/60"
            />
          </div>
        </div>

        <div class="space-y-1">
          <label class="text-sub font-medium">工具用途说明（告诉 AI 何时调用）*</label>
          <input
            v-model="description"
            type="text"
            placeholder="例如：根据身高和体重计算 BMI 指数并给出评级"
            class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main focus:outline-none focus:border-primary/60"
          />
        </div>

        <div class="space-y-1">
          <label class="text-sub font-medium">参数示例 (JSON)</label>
          <input
            v-model="paramsHint"
            type="text"
            placeholder='例如：{"heightCm": 175, "weightKg": 68}'
            class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main font-mono focus:outline-none focus:border-primary/60"
          />
        </div>

        <div class="space-y-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label class="text-sub font-medium">执行代码 (JavaScript，入参为 <code class="font-mono text-primary-light">args</code>，用 <code class="font-mono text-primary-light">return</code> 返回结果) *</label>
          </div>
          <textarea
            v-model="handlerCode"
            rows="4"
            placeholder="return { result: Number(args.a) + Number(args.b) };"
            class="w-full px-3 py-2 rounded-xl bg-card border border-subtle text-main font-mono text-[11px] focus:outline-none focus:border-primary/60 resize-y"
          />
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div class="flex items-center gap-2 flex-1 min-w-[200px]">
            <input
              v-model="testArgsJson"
              type="text"
              placeholder='测试入参 JSON，如 {"heightCm":175,"weightKg":68}'
              class="flex-1 px-2.5 py-1.5 rounded-lg bg-card border border-subtle text-[11px] font-mono text-main focus:outline-none"
            />
            <button
              type="button"
              :disabled="isTesting"
              class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-elevated border border-subtle text-sub hover:text-main disabled:opacity-50"
              @click="handleTestRun"
            >
              <Play class="w-3 h-3" />
              <span>{{ isTesting ? '沙箱执行中...' : '沙箱试运行' }}</span>
            </button>
          </div>

          <label class="flex items-center gap-2 cursor-pointer select-none text-[11px] text-sub">
            <input
              v-model="isPublic"
              type="checkbox"
              class="rounded bg-card border-subtle text-primary focus:ring-primary w-3.5 h-3.5"
            />
            <span>设为全局共享（关闭时仅自己可见）</span>
          </label>
          <button
            type="button"
            :disabled="isSaving"
            class="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl cyber-btn-primary font-semibold"
            @click="handleSaveTool"
          >
            <Plus class="w-3.5 h-3.5" />
            <span>保存并启用工具</span>
          </button>
        </div>

        <div
          v-if="testOutput !== null"
          class="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 font-mono text-[11px] text-emerald-500"
        >
          隔离 Worker 试运行返回{{ testDurationMs !== null ? ` (${testDurationMs}ms)` : '' }}：{{ testOutput }}
        </div>
      </div>

      <!-- 已注册工具列表 -->
      <div class="space-y-2">
        <div class="text-xs font-semibold text-main">
          已注册自定义工具（{{ configStore.customTools.length }}）
        </div>
        <div
          v-if="configStore.customTools.length === 0"
          class="p-4 rounded-xl border border-dashed border-subtle text-center text-xs text-muted"
        >
          暂无自定义工具，点击上方「填入示例」快速体验！
        </div>
        <div v-else class="space-y-2">
          <div
            v-for="t in configStore.customTools"
            :key="t.id"
            class="p-3 rounded-xl bg-elevated/50 border border-subtle flex items-center justify-between gap-3 text-xs"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="font-semibold text-main">{{ t.title }}</span>
                <span class="px-1.5 py-0.5 rounded bg-primary/15 text-primary-light font-mono text-[10px]">
                  @{{ t.name }}
                </span>
                <span
                  class="px-1.5 py-0.5 rounded text-[10px] border"
                  :class="
                    t.isPublic === false
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  "
                >
                  {{ t.isPublic === false ? '私有' : '共享' }}
                </span>
              </div>
              <p class="text-[11px] text-muted truncate mt-0.5">
                {{ t.description }}
              </p>
            </div>
            <button
              v-if="authStore.isLoggedIn && t.canManage !== false"
              type="button"
              class="p-1.5 rounded-lg text-muted hover:text-red-400 hover:bg-elevated transition-colors shrink-0"
              title="删除工具"
              @click="configStore.deleteCustomTool(t.id)"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
