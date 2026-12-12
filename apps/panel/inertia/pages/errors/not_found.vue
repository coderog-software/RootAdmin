<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { CrEmptyState } from '@rootadmin/ui'
</script>

<template>
  <Head title="Not found" />
  <div class="ra-auth">
    <div class="cr-card ra-auth__panel">
      <div class="cr-card__section">
        <CrEmptyState title="Page not found" icon="search" center>
          That page doesn't exist. <a class="cr-link" href="/overview">Go to Overview</a>
        </CrEmptyState>
      </div>
    </div>
  </div>
</template>
