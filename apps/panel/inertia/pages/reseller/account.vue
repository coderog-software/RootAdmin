<script setup lang="ts">
import { computed } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { CrCard } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import PeopleCard from '~/components/people_card.vue'
import BrandForm, { type BrandView } from '~/components/brand_form.vue'
import DomainClaimsCard from '~/components/domain_claims_card.vue'
import { urlFor } from '~/client'

const props = defineProps<{
  reseller: { id: string; name: string; status: string }
  brandForm: BrandView
  claims: {
    id: string
    hostname: string
    verified: boolean
    record: { name: string; value: string }
    lastError: string | null
  }[]
  people: { id: number; email: string; fullName: string | null; disabled: boolean }[]
  invites: { id: number; email: string; expiresAt: string | null }[]
}>()
const page = usePage()
const suspended = computed(() => props.reseller.status === 'suspended')
</script>

<template>
  <Head title="Team and brand" />
  <AppLayout title="Team and brand">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Team and brand</h1>
        <div class="cr-page-header__meta">
          Who can manage {{ reseller.name }}'s customers, and how the panel looks to you and them.
        </div>
      </div>
    </div>
    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <PeopleCard
          title="Your team"
          :people="people"
          :invites="invites"
          :invite-url="urlFor('reseller.invite')"
          :toggle-url="(id: number) => urlFor('reseller.people.toggle', { id })"
          :self-id="page.props.user?.id ?? null"
          placeholder="name@yourcompany.example"
        >
          <p class="cr-text-sm cr-text-secondary">
            Everyone here can manage your customers, packages and brand.
          </p>
        </PeopleCard>
        <DomainClaimsCard :reseller-id="reseller.id" :claims="claims" :disabled="suspended" />
      </div>
      <CrCard title="Your brand">
        <div class="cr-card__section">
          <p class="cr-text-sm cr-text-secondary">
            You and your customers' people see this name, colour and logo instead of your
            provider's. Empty fields use your provider's.
          </p>
        </div>
        <BrandForm
          :brand="brandForm"
          operation="reseller.brand.set"
          :input="{ resellerId: reseller.id }"
          :name-placeholder="reseller.name"
          :disabled="suspended"
        />
      </CrCard>
    </div>
  </AppLayout>
</template>
