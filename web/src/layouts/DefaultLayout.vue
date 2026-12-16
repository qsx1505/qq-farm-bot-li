<script setup lang="ts">
import { useResizeObserver } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, provide, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import MobileBottomNav from '@/components/MobileBottomNav.vue'
import PageHeader from '@/components/PageHeader.vue'
import Sidebar from '@/components/Sidebar.vue'
import { SPACE_TRANSITION_STYLE, spaceTransition } from '@/components/space-transition'
import SpaceTransition from '@/components/SpaceTransition.vue'
import { useAppStore } from '@/stores/app'

// ===== 菜单 chunk 空闲预取 =====
// 菜单路由全部是懒加载，首次点击要等 chunk 下载（36~148KB）+ 组件挂载。
// 进入面板后在空闲时间逐个预热，点击菜单时直接用缓存，只剩挂载与数据请求。
const MENU_CHUNK_LOADERS: Array<() => Promise<unknown>> = [
  () => import('@/views/Personal.vue'),
  () => import('@/views/Illustrated.vue'),
  () => import('@/views/ActivityCenter.vue'),
  () => import('@/views/Friends.vue'),
  () => import('@/views/Analytics.vue'),
  () => import('@/views/SolarCalendar.vue'),
  () => import('@/views/GameMall.vue'),
  () => import('@/views/Settings.vue'),
  () => import('@/views/RanchOverview.vue'),
  () => import('@/views/Ranch.vue'),
  () => import('@/views/RanchStrategy.vue'),
]

function prefetchMenuChunks(): void {
  let index = 0
  const next = (): void => {
    if (index >= MENU_CHUNK_LOADERS.length)
      return
    const load = MENU_CHUNK_LOADERS[index++]
    const run = (): void => {
      Promise.resolve()
        .then(() => load())
        .catch(() => {})
        .finally(() => setTimeout(next, 200))
    }
    const w = window as any
    if (typeof w.requestIdleCallback === 'function')
      w.requestIdleCallback(() => run(), { timeout: 5000 })
    else
      setTimeout(run, 500)
  }
  next()
}

const appStore = useAppStore()
const route = useRoute()
const { sidebarOpen, activityDetailOpen } = storeToRefs(appStore)
// 页头固定在滚动区之外；活动详情自带标题栏，打开时隐藏通用页头。
const activityDetail = computed(() => ['activity-center', 'ranch-activity-center'].includes(String(route.name)) && activityDetailOpen.value)
const showPageHeader = computed(() => !route.meta.fullBleed && !activityDetail.value)
const scrolled = ref(false)
const scrollEl = ref<HTMLElement | null>(null)
const pageTabsTarget = ref<HTMLElement | null>(null)
provide('page-tabs-target', pageTabsTarget)

function measureScrollbar() {
  const el = scrollEl.value
  if (!el)
    return
  // 页头右边缘与滚动区对齐：经典滚动条占位时让出它的宽度，悬浮滚动条（手机）为 0。
  el.parentElement?.style.setProperty('--scrollbar-w', `${Math.max(0, el.offsetWidth - el.clientWidth)}px`)
}

function onPageScroll(event: Event) {
  scrolled.value = (event.target as HTMLElement).scrollTop > 2
}

watch(() => route.fullPath, async () => {
  scrolled.value = false
  await nextTick()
  scrollEl.value?.scrollTo({ top: 0 })
  measureScrollbar()
}, { immediate: true })
useResizeObserver(scrollEl, measureScrollbar)

onMounted(() => {
  // 等首屏稳定后再预取，避免与首屏资源抢带宽
  setTimeout(prefetchMenuChunks, 1500)
})
</script>

<template>
  <div
    class="liquid-layout w-screen flex overflow-hidden"
    :data-space-phase="spaceTransition?.phase"
    :style="SPACE_TRANSITION_STYLE"
    :inert="!!spaceTransition"
  >
    <div
      v-if="sidebarOpen"
      class="navigation-overlay fixed inset-0 z-40 lg:hidden"
      @click="appStore.closeSidebar"
    />

    <Sidebar />

    <main class="app-main relative h-full min-h-0 min-w-0 flex flex-1 flex-col overflow-hidden">
      <div class="app-content min-h-0 flex flex-1 flex-col overflow-hidden" :class="{ 'is-scrolled': scrolled }">
        <div v-if="showPageHeader" class="page-header-bar">
          <div class="page-header-content">
            <PageHeader />
            <div ref="pageTabsTarget" class="page-tabs-host" />
          </div>
        </div>
        <div
          ref="scrollEl"
          class="page-scroll custom-scrollbar flex flex-1 flex-col"
          :class="[
            route.meta.fullBleed ? 'overflow-hidden p-0' : 'overflow-y-auto',
            { 'page-scroll--fill': activityDetail },
          ]"
          @scroll.passive="onPageScroll"
        >
          <RouterView v-slot="{ Component, route: currentRoute }">
            <div :key="currentRoute.path" class="page-view min-h-0 min-w-0 w-full flex flex-1 flex-col">
              <component :is="Component" />
            </div>
          </RouterView>
        </div>
      </div>
    </main>

    <MobileBottomNav v-if="!route.meta.fullBleed" />
    <SpaceTransition />
  </div>
</template>

<style scoped>
.liquid-layout {
  height: 100dvh;
}

@media (prefers-reduced-motion: no-preference) {
  .page-view {
    animation: page-arrive 160ms ease-out;
  }
}
@keyframes page-arrive {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.navigation-overlay {
  background: rgba(30, 39, 32, 0.32);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
}

/* 页头和内容共用左右留白，顶栏透出页面原有的渐变背景。 */
.app-content {
  --page-pad: clamp(16px, 2.4vw, 34px);
  --sticky-top: 0px;
}

.page-header-bar {
  position: relative;
  z-index: 20;
  flex-shrink: 0;
  margin-right: var(--scrollbar-w, 0px);
  padding: 16px var(--page-pad) 12px;
  background: transparent;
}

.page-header-content {
  width: 100%;
  max-width: 1580px;
  margin-inline: auto;
}

.page-header-bar:has(.page-tabs) {
  padding-bottom: 0;
}

.page-tabs-host:empty {
  display: none;
}

.page-scroll {
  position: relative;
  z-index: 0;
  min-height: 0;
  padding: 0 var(--page-pad) 28px;
  isolation: isolate;
  /* overflow-y:auto 会让浏览器把 overflow-x 也算成 auto；内容一旦超宽就能横向拖动。
     显式关掉横向滚动，避免手机上误触左右滑。内部需要横滑的 tab 栏自己带 overflow-x:auto，不受影响。 */
  overflow-x: hidden;
}

.page-scroll > :deep(*) {
  flex: 0 0 auto;
  width: 100%;
  max-width: 1580px;
  margin-block-start: 16px;
  margin-inline: auto;
}

/* 活动详情隐藏通用页头；普通详情沿用页面滚动，游戏外壳保留内部滚动。 */
.page-scroll--fill > :deep(*) {
  margin-block-start: 0;
  flex: 1 1 auto;
  min-height: 0;
}

.page-scroll--fill :deep(.activity-shell) {
  flex: 1 1 auto;
  min-height: 0;
}

@media (max-width: 1023px) {
  .app-content {
    --page-pad: 12px;
  }

  .page-header-bar {
    padding-top: 12px;
  }

  .page-scroll {
    /* 底部导航是悬浮的，留出它的高度，最后一张卡片和按钮不会被挡住。 */
    padding: 0 var(--page-pad) calc(104px + env(safe-area-inset-bottom));
    scroll-padding-bottom: calc(104px + env(safe-area-inset-bottom));
  }

  .page-scroll:not(.page-scroll--fill) > :deep(*) {
    margin-block-start: 14px;
  }
}

@media (max-width: 480px) {
  .app-content {
    --page-pad: 8px;
  }
}
</style>
