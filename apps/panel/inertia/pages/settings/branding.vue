<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { CrCard } from '@rootadmin/ui'
import SettingsLayout from '~/layouts/settings_layout.vue'
import BrandForm, { type BrandView } from '~/components/brand_form.vue'

defineProps<{ brandForm: BrandView }>()
</script>

<template>
  <Head title="Branding" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <CrCard title="Branding">
      <div class="cr-card__section">
        <p class="cr-text-sm cr-text-secondary">
          The name, colour and logo everyone sees, on every page and the sign-in page. Resellers can
          set their own for their people and their customers.
        </p>
      </div>
      <BrandForm :brand="brandForm" operation="panel.brand.set" />
    </CrCard>
  </SettingsLayout>
</template>
