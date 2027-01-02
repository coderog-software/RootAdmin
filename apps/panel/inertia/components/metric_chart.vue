<script setup lang="ts">
import { computed, ref } from 'vue'

/**
 * A single-series line chart for a percentage over time (M11), drawn as
 * plain SVG: no chart library. Hover or arrow keys move a crosshair that
 * snaps to the nearest sample; the data is also listed in a table.
 */
const props = defineProps<{
  title: string
  points: { at: string; value: number | null }[]
  unit?: string
  max?: number
  /** Samples further apart than this break the line (agent offline). */
  gapMinutes?: number
  /** Shown in the header instead of the latest value, e.g. a total for the range. */
  summary?: string
}>()

const W = 600
const H = 140
const PAD = { top: 8, right: 4, bottom: 8, left: 40 }
const plotW = W - PAD.left - PAD.right
const plotH = H - PAD.top - PAD.bottom
const unit = computed(() => props.unit ?? '%')
const max = computed(() => {
  const top = Math.max(0, ...props.points.map((p) => p.value ?? 0))
  return props.max ?? (top > 0 ? Math.ceil(top * 1.2) : 1)
})

const times = computed(() => props.points.map((p) => new Date(p.at).getTime()))
const t0 = computed(() => times.value[0] ?? 0)
const t1 = computed(() => times.value[times.value.length - 1] ?? 1)
const x = (t: number) =>
  PAD.left + (t1.value === t0.value ? plotW : ((t - t0.value) / (t1.value - t0.value)) * plotW)
const y = (v: number) => PAD.top + plotH - (Math.min(v, max.value) / max.value) * plotH

/** Line segments, broken where samples are missing or far apart (agent offline). */
const segments = computed(() => {
  const out: string[][] = []
  let cur: string[] = []
  props.points.forEach((p, i) => {
    const gap = i > 0 && times.value[i] - times.value[i - 1] > (props.gapMinutes ?? 5) * 60_000
    if (p.value === null || gap) {
      if (cur.length) out.push(cur)
      cur = []
    }
    if (p.value !== null) cur.push(`${x(times.value[i]).toFixed(1)},${y(p.value).toFixed(1)}`)
  })
  if (cur.length) out.push(cur)
  return out
})
const areas = computed(() =>
  segments.value
    .filter((s) => s.length > 1)
    .map((s) => {
      const first = s[0].split(',')[0]
      const last = s[s.length - 1].split(',')[0]
      const base = (PAD.top + plotH).toFixed(1)
      return `M${first},${base} L${s.join(' L')} L${last},${base} Z`
    })
)

const latest = computed(() => [...props.points].reverse().find((p) => p.value !== null) ?? null)
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
const fmt = (v: number | null) =>
  v === null ? 'No data' : `${(Math.round(v * 10) / 10).toLocaleString()}${unit.value}`

/** Axis labels: whole numbers, or one decimal for small scales (0.5, not a second "1"). */
const axis = (v: number) =>
  (max.value >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toLocaleString()

const active = ref<number | null>(null)
const svg = ref<SVGSVGElement | null>(null)
function nearest(clientX: number) {
  const box = svg.value?.getBoundingClientRect()
  if (!box || !props.points.length) return
  const px = ((clientX - box.left) / box.width) * W
  let best = 0
  let dist = Infinity
  times.value.forEach((t, i) => {
    const d = Math.abs(x(t) - px)
    if (d < dist) {
      dist = d
      best = i
    }
  })
  active.value = best
}
function key(e: KeyboardEvent) {
  if (!props.points.length) return
  const last = props.points.length - 1
  if (e.key === 'ArrowLeft') active.value = Math.max(0, (active.value ?? last) - 1)
  else if (e.key === 'ArrowRight') active.value = Math.min(last, (active.value ?? 0) + 1)
  else return
  e.preventDefault()
}
const point = computed(() => (active.value === null ? null : props.points[active.value]))
const tipLeft = computed(() =>
  active.value === null ? 0 : (x(times.value[active.value]) / W) * 100
)
</script>

<template>
  <figure class="ra-chart">
    <figcaption class="ra-chart__head">
      <span class="cr-text-secondary">{{ title }}</span>
      <span class="ra-chart__value">{{ summary ?? (latest ? fmt(latest.value) : 'No data') }}</span>
    </figcaption>
    <div class="ra-chart__plot">
      <svg
        ref="svg"
        :viewBox="`0 0 ${W} ${H}`"
        preserveAspectRatio="none"
        role="img"
        tabindex="0"
        :aria-label="`${title}: ${latest ? fmt(latest.value) : 'no data'} now. Use the arrow keys to read earlier values.`"
        @pointermove="nearest($event.clientX)"
        @pointerleave="active = null"
        @keydown="key"
        @blur="active = null"
      >
        <g class="ra-chart__grid">
          <line
            v-for="f in [0, 0.5, 1]"
            :key="f"
            :x1="PAD.left"
            :x2="W - PAD.right"
            :y1="y(max * f)"
            :y2="y(max * f)"
          />
        </g>
        <path v-for="(d, i) in areas" :key="`a${i}`" class="ra-chart__area" :d="d" />
        <polyline
          v-for="(s, i) in segments"
          :key="`s${i}`"
          class="ra-chart__line"
          :points="s.join(' ')"
        />
        <template v-if="point && active !== null">
          <line
            class="ra-chart__cross"
            :x1="x(times[active])"
            :x2="x(times[active])"
            :y1="PAD.top"
            :y2="PAD.top + plotH"
          />
          <circle
            v-if="point.value !== null"
            class="ra-chart__dot"
            :cx="x(times[active])"
            :cy="y(point.value)"
            r="4"
          />
        </template>
      </svg>
      <!-- Axis labels are HTML so the stretched SVG never distorts the text. -->
      <span
        v-for="f in [0, 0.5, 1]"
        :key="`l${f}`"
        class="ra-chart__axis ra-chart__y"
        :style="{ top: `${(y(max * f) / H) * 100}%` }"
        >{{ axis(max * f) }}{{ unit }}</span
      >
      <div v-if="point" class="ra-chart__tip" :style="{ left: `${tipLeft}%` }" aria-hidden="true">
        <strong>{{ fmt(point.value) }}</strong>
        <span>{{ fmtTime(point.at) }}</span>
      </div>
      <p v-if="!points.length" class="ra-chart__empty cr-text-muted">No samples yet</p>
    </div>
    <div
      v-if="points.length"
      class="ra-chart__x ra-chart__axis"
      :style="{ paddingLeft: `${(PAD.left / W) * 100}%` }"
    >
      <span>{{ fmtTime(points[0].at) }}</span>
      <span>{{ fmtTime(points[points.length - 1].at) }}</span>
    </div>
    <details v-if="points.length" class="ra-chart__data">
      <summary class="cr-text-muted">Data</summary>
      <table class="cr-table">
        <thead>
          <tr>
            <th>Time</th>
            <th class="is-num">{{ title }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in [...points].reverse().slice(0, 120)" :key="p.at">
            <td>{{ fmtTime(p.at) }}</td>
            <td class="is-num">{{ fmt(p.value) }}</td>
          </tr>
        </tbody>
      </table>
    </details>
  </figure>
</template>
