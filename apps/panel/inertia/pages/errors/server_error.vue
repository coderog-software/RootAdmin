<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { CrEmptyState } from '@rootadmin/ui'
</script>

<template>
  <Head title="Something went wrong" />
  <div class="ra-auth">
    <div class="cr-card ra-auth__panel">
      <div class="cr-card__section">
        <CrEmptyState title="Something went wrong" icon="alert" center>
          The error was logged. Try again, or
          <a class="cr-link" href="/overview">go to Overview</a>.
        </CrEmptyState>
      </div>
    </div>
  </div>
</template>
