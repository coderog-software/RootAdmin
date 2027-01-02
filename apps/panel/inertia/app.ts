import '@fontsource-variable/inter'
import '@rootadmin/ui/coderog.css'
import './css/app.css'
import { client } from '~/client'
import { brandName } from '~/brand'
import { createInertiaApp } from '@inertiajs/vue3'
import { TuyauProvider } from '@adonisjs/inertia/vue'
import { createApp, type DefineComponent, h } from 'vue'
import { resolvePageComponent } from '@adonisjs/inertia/helpers'

createInertiaApp({
  title: (title) => (title ? `${title} · ${brandName.value}` : brandName.value),
  resolve: (name) => {
    return resolvePageComponent(
      `./pages/${name}.vue`,
      import.meta.glob<DefineComponent>('./pages/**/*.vue')
    )
  },
  setup({ el, App, props, plugin }) {
    const brand = props.initialPage.props.brand as { name?: string } | undefined
    if (brand?.name) brandName.value = brand.name
    createApp({ render: () => h(TuyauProvider, { client }, { default: () => h(App, props) }) })
      .use(plugin)
      .mount(el)
  },
  progress: {
    color: '#6d5efc',
  },
})
