<script setup lang="ts">
import { watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { CrToastRegion, useToast } from '@rootadmin/ui'

const page = usePage()
const { toast } = useToast()

watch(
  () => page.flash,
  (flash) => {
    if (flash?.error) toast(flash.error, { tone: 'critical' })
    if (flash?.success) toast(flash.success)
  },
  { immediate: true }
)
</script>

<template>
  <CrToastRegion />
</template>
