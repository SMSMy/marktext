<template>
  <setting-row
    class="pref-range-item"
    :description="description"
    :notes="notes"
    :more="more"
    :disabled="disable"
  >
    <template #default="{ descriptionId }">
      <div class="range-control">
        <el-slider
          v-model="selectValue"
          :aria-label="description"
          :aria-describedby="descriptionId"
          :disabled="disable"
          :min="min"
          :max="max"
          :format-tooltip="(value: number) => value + (unit || '')"
          :step="step"
          @change="select"
        />
        <span class="value">{{ selectValue }} {{ unit }}</span>
      </div>
    </template>
  </setting-row>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import SettingRow from '../settingRow.vue'
import type { PrefControlBaseProps } from '../types'

interface RangeProps extends PrefControlBaseProps {
  value: number
  min?: number
  max?: number
  onChange: (value: number) => void
  unit?: string
  step?: number
}

const props = withDefaults(defineProps<RangeProps>(), {
  description: '',
  more: '',
  notes: '',
  unit: '',
  disable: false
})

const selectValue = ref(props.value)

watch(
  () => props.value,
  (value, oldValue) => {
    if (value !== oldValue) {
      selectValue.value = value
    }
  }
)

const select = (value: number | number[]) => {
  // el-slider may emit number[] in range mode; this control is single-value only.
  if (typeof value === 'number') {
    props.onChange(value)
  }
}

// Element Plus 2.14.7 computes slider geometry from physical `clientX` and writes
// physical `left` offsets, so in RTL both the fill and pointer math would stay
// LTR. Mirror the horizontal axis in CSS and invert pointer/arrow events on the
// slider's own ancestry before Element Plus reads them. Only events inside the
// slider are mirrored, leaving the surrounding preference controls untouched.
const isRtl = (): boolean =>
  typeof document !== 'undefined' && document.documentElement.dir === 'rtl'

const isHorizontalSliderTarget = (target: unknown): boolean => {
  if (!(target instanceof Element)) return false
  const slider = target.closest('.el-slider')
  return !!slider && !slider.classList.contains('is-vertical')
}

const mirrorTouchList = (touchList: TouchList, mirror: (clientX: number) => number): void => {
  for (const touch of Array.from(touchList)) {
    Object.defineProperty(touch, 'clientX', {
      configurable: true,
      value: mirror(touch.clientX)
    })
  }
}

const mirrorClientX = (event: Event, slider: Element): void => {
  const { left, width } = slider.getBoundingClientRect()
  const midX = left + width / 2
  const mirror = (clientX: number): number => 2 * midX - clientX
  const touchEvent = event as TouchEvent
  if (touchEvent.touches && touchEvent.touches.length > 0) {
    mirrorTouchList(touchEvent.touches, mirror)
  }
  if (touchEvent.changedTouches && touchEvent.changedTouches.length > 0) {
    mirrorTouchList(touchEvent.changedTouches, mirror)
  }
  if (touchEvent.touches && touchEvent.touches.length > 0) return
  Object.defineProperty(event, 'clientX', {
    configurable: true,
    value: mirror((event as MouseEvent).clientX)
  })
}

const mirrorArrowKey = (event: Event): void => {
  const keyboardEvent = event as KeyboardEvent
  const mirror = (value: string): string =>
    value === 'ArrowLeft' ? 'ArrowRight' : value === 'ArrowRight' ? 'ArrowLeft' : value
  const key = mirror(keyboardEvent.key)
  if (key !== keyboardEvent.key) {
    Object.defineProperty(event, 'key', { configurable: true, value: key })
  }
  const code = mirror(keyboardEvent.code)
  if (code !== keyboardEvent.code) {
    Object.defineProperty(event, 'code', { configurable: true, value: code })
  }
}

let activeMouseSlider: Element | null = null

const resolveSlider = (event: Event): Element | null => {
  if (activeMouseSlider && event.type === 'mousemove') return activeMouseSlider
  if (!isHorizontalSliderTarget(event.target)) return null
  return (event.target as Element).closest('.el-slider')
}

const handlePointerCapture = (event: Event): void => {
  if (!isRtl()) return
  const slider = resolveSlider(event)
  if (!slider) return
  if (event.type === 'mousedown') activeMouseSlider = slider
  mirrorClientX(event, slider)
}

const handleMouseUpCapture = (): void => {
  activeMouseSlider = null
}

const handleKeyCapture = (event: Event): void => {
  if (!isRtl() || !isHorizontalSliderTarget(event.target)) return
  mirrorArrowKey(event)
}

onMounted(() => {
  window.addEventListener('mousedown', handlePointerCapture, true)
  window.addEventListener('mousemove', handlePointerCapture, true)
  window.addEventListener('mouseup', handleMouseUpCapture, true)
  window.addEventListener('touchstart', handlePointerCapture, true)
  window.addEventListener('touchmove', handlePointerCapture, true)
  window.addEventListener('keydown', handleKeyCapture, true)
})

onBeforeUnmount(() => {
  activeMouseSlider = null
  window.removeEventListener('mousedown', handlePointerCapture, true)
  window.removeEventListener('mousemove', handlePointerCapture, true)
  window.removeEventListener('mouseup', handleMouseUpCapture, true)
  window.removeEventListener('touchstart', handlePointerCapture, true)
  window.removeEventListener('touchmove', handlePointerCapture, true)
  window.removeEventListener('keydown', handleKeyCapture, true)
})
</script>

<style>
.pref-range-item .range-control {
  display: flex;
  align-items: center;
  gap: 12px;
}
.pref-range-item .el-slider {
  min-width: 0;
  flex: 1;
}
.pref-range-item .value {
  min-width: 54px;
  text-align: end;
  white-space: nowrap;
}
.pref-range-item .el-slider__runway,
.pref-range-item .el-slider__bar {
  height: 4px;
}
.pref-range-item .el-slider__button {
  width: 12px;
  height: 12px;
}
/* Element Plus positions the slider from physical LTR coordinates. Mirror the
   whole horizontal control and invert events in script so clicks and drags stay
   aligned with the mirrored fill. */
:dir(rtl) .pref-range-item .el-slider:not(.is-vertical) {
  transform: scaleX(-1);
}
</style>
