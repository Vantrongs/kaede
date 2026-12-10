<script setup lang="ts">
import { useDraggable, useElementSize, useIntervalFn, useWindowSize } from "@vueuse/core";
import { computed, inject, ref, useTemplateRef, watch } from "vue";

import { useConfigColors } from "@/composables/use-config-colors.ts";
import { TranslationsContextKey } from "@/constants/application.ts";
import { isManagedDownloadMap } from "@/lib/network/download-map.ts";
import { instanceStates } from "@/states/instance.ts";
import type { LauncherStatusesType } from "@/types/launcher/launch/launch-status.type.ts";
import type { TranslationsStateType } from "@/types/translations/translations.type.ts";

const { statuses } = defineProps<{ "statuses": LauncherStatusesType }>();
const Translations = inject<TranslationsStateType>(TranslationsContextKey);

const container = useTemplateRef("container");

const { styles } = useConfigColors();
const { width, height } = useWindowSize();
const { "width": elementWidth } = useElementSize(container);
const { position } = useDraggable(container, {
  "containerElement": document.getElementById("app"),
  "initialValue"    : { "x": 0, "y": 0 },
});

const currentDownloadSpeed = ref("0.00");
const currentDownloadCount = ref(0);
const downloadMap = computed(() => statuses.downloads?.current);
// Extensions can retain a raw reference and mutate their Map outside Vue.
const shouldPoll = computed(() => {
  const map = downloadMap.value;

  return map !== undefined && (!isManagedDownloadMap(map) || map.size > 0);
});

function sampleDownloads(): void {
  const current = statuses.downloads?.current;
  let speed = 0;

  if (current) {
    for (const [, bytesPerSecond] of current.values()) {
      speed += bytesPerSecond;
    }
  }
  currentDownloadCount.value = current?.size ?? 0;
  currentDownloadSpeed.value = (speed / (1024 * 1024)).toFixed(2);
}

const { resume, pause } = useIntervalFn(sampleDownloads, 100, { "immediate": false });

watch([shouldPoll, (): LauncherStatusesType => statuses, downloadMap], ([active], _, onCleanup) => {
  if (active) {
    sampleDownloads();
    resume();
    onCleanup(() => {
      pause();
      currentDownloadCount.value = 0;
      currentDownloadSpeed.value = "0.00";
    });
  }
}, { "immediate": true });

watch(
  [(): LauncherStatusesType["downloads"] => statuses.downloads, elementWidth, width, height],
  () => {
    position.value.x = width.value - elementWidth.value - 32;
    position.value.y = 16;
  },
  { "immediate": true, "flush": "post" },
);
</script>

<template>
  <div
    ref="container"
    id="__layout__launch-progress-downloads-count"
    class="absolute z-9800 flex flex-col cursor-move items-end gap-1 rounded-md p-2 leading-none opacity-60"
    :style="{
      'backdrop-filter': styles.widget.backdropFilter,
      'background'     : styles.widget.background,
      'color'          : styles.widget.color,
      'transform'      : `translate(${position.x}px, ${position.y}px)`,
    }"
  >
    <div
      v-if="statuses.instanceId"
      id="__layout__launch-progress-current-id"
      class="text-sm"
    >
      {{ instanceStates[statuses.instanceId].name }} (status)
    </div>
    <div
      v-if="currentDownloadSpeed !== '0.00'"
      id="__layout__launch-progress-current-speed"
      class="text-sm"
    >
      {{ currentDownloadSpeed }} MB/s
    </div>
    <div
      v-if="currentDownloadCount > 0"
      id="__layout__launch-progress-current-downloads"
      class="text-sm"
    >
      Downloading {{ currentDownloadCount }} objects
    </div>
    <div
      v-if="statuses.downloads.total > 0"
      id="__layout__launch-progress-downloads-info"
      class="text-sm"
    >
      Finished {{ statuses.downloads.success }} out of {{ statuses.downloads.total }}
    </div>
    <div
      v-if="statuses.downloads.failed > 0"
      id="__layout__launch-progress-failed-downloads"
      class="text-sm text-red-300"
    >
      Failed to download {{ statuses.downloads.failed }} objects
    </div>
    <div
      v-if="statuses.current"
      id="__layout__launch-progress-current-status"
    >
      {{ Translations?.Messages?.[`general.launch-status.${statuses.current}`] }}
    </div>
  </div>
</template>
