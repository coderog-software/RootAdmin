<script setup lang="ts">
import CrIcon from './CrIcon.vue'
import { useShell } from '../composables/useShell.js'
import { useTheme } from '../composables/useTheme.js'

/**
 * The framework's app shell (`.cr-app`): dark sidebar, floating canvas,
 * optional assistant column. State lives in Vue instead of coderog.js.
 */
defineProps<{ brand: string; brandMark: string; title?: string }>()
const { collapsed, navOpen, assistantOpen, toggleSidebar, toggleAssistant, openCommand } = useShell()
const { theme, toggleTheme } = useTheme()
</script>

<template>
  <div
    :class="[
      'cr-app',
      collapsed && 'is-collapsed',
      navOpen && 'is-nav-open',
      assistantOpen && 'has-assistant',
    ]"
  >
    <aside class="cr-sidebar" aria-label="Primary">
      <div class="cr-sidebar__head">
        <slot name="brand">
          <span class="cr-brand"><span class="cr-brand__mark">{{ brandMark }}</span><span class="cr-brand__name">{{ brand }}</span></span>
        </slot>
        <button class="cr-shell-btn" type="button" aria-label="Toggle sidebar" @click="toggleSidebar">
          <CrIcon name="sidebar" />
        </button>
      </div>
      <button class="cr-sidebar__search" type="button" @click="openCommand">
        <CrIcon name="search" /><span>Search</span><span class="cr-kbd">⌘K</span>
      </button>
      <nav class="cr-nav" @click="navOpen = false"><slot name="nav" /></nav>
      <div class="cr-sidebar__foot"><slot name="sidebar-foot" /></div>
    </aside>

    <main class="cr-main">
      <div class="cr-main__scroll">
        <header class="cr-topbar">
          <button class="cr-btn cr-btn--plain cr-btn--icon cr-topbar__menu" type="button" aria-label="Open navigation" @click="toggleSidebar">
            <CrIcon name="menu" />
          </button>
          <nav class="cr-breadcrumb" aria-label="Breadcrumb"><slot name="breadcrumb">{{ title }}</slot></nav>
          <div class="cr-topbar__actions">
            <slot name="topbar-actions" />
            <div class="cr-toolbar">
              <button class="cr-btn cr-btn--icon" type="button" :aria-label="theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'" @click="toggleTheme">
                <CrIcon :name="theme === 'dark' ? 'sun' : 'moon'" />
              </button>
              <button v-if="$slots.assistant" class="cr-btn cr-btn--icon" type="button" aria-label="Toggle assistant" :aria-pressed="assistantOpen" @click="toggleAssistant">
                <CrIcon name="sparkles" />
              </button>
            </div>
          </div>
        </header>
        <div class="cr-page"><slot /></div>
      </div>
    </main>

    <div v-if="$slots.assistant" class="cr-assistant-col">
      <aside class="cr-assistant" aria-label="Assistant"><slot name="assistant" /></aside>
    </div>
    <div class="cr-scrim" @click="navOpen = false" />
  </div>
</template>
