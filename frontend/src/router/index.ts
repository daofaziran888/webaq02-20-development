import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    // 工作台与交付接件都按需加载，首次进入概览页不下载这些脚本。
    {
      path: '/:moduleKey',
      name: 'module',
      component: () => import('@/views/WorkbenchView.vue'),
      props: true,
    },
    {
      path: '/photo-deliveries',
      name: 'photo-deliveries',
      component: () => import('@/views/PhotoDeliveryView.vue'),
    },
  ],
})

export default router
