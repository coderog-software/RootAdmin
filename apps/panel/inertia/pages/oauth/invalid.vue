<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth_layout.vue'

defineOptions({ layout: AuthLayout })
defineProps<{ reason: string }>()
</script>

<template>
  <Head title="Cannot connect the app" />
  <h1 class="cr-h2">This app cannot be connected</h1>
  <p class="cr-text-secondary">{{ reason }}</p>
  <Link route="overview" class="cr-btn cr-btn--block">Go to RootAdmin</Link>
</template>
