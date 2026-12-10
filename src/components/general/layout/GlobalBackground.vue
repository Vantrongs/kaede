<script setup lang="ts">
import { useEventListener } from "@vueuse/core";
import { computed, useTemplateRef, watch } from "vue";

import Image from "@/components/general/base/Image.vue";
import { globalStates } from "@/states/global.ts";
import type {
  GlobalStatesType,
} from "@/types/application/global-states.type.ts";
import type { DeepNonNullable } from "@/types/utils/deep-non-nullable.type.ts";

const video = useTemplateRef<HTMLVideoElement>("video");

function clearOutgoingId(element: Element): void {
  element.removeAttribute("id");
}

function syncPlayback(): void {
  if (document.hidden) {
    video.value?.pause();
  } else {
    void video.value?.play().catch(() => {});
  }
}

useEventListener(document, "visibilitychange", syncPlayback);

const image = computed((): DeepNonNullable<GlobalStatesType["ui"]["background"]> => {
  const background = globalStates?.ui?.background;

  return {
    "key"    : background?.key ?? background?.image ?? "",
    "image"  : background?.image ?? "",
    "blur"   : background?.blur ?? 0,
    "color"  : background?.color || "rgba(28, 28, 28, 0.6)",
    "isVideo": background?.isVideo ?? false,
  };
});

watch([video, (): string => image.value.image], ([current], _, onCleanup) => {
  if (current) {
    onCleanup(() => current.pause());
    syncPlayback();
  }
}, { "flush": "post" });
</script>

<template>
  <div
    id="__router__background-wrapper"
    class="absolute bottom-0 left-0 right-0 top-0"
    :style="{
      backgroundColor: image.color,
    }"
  >
    <div
      v-if="image.blur !== 0"
      id="__router__background-blur"
      class="absolute bottom-0 left-0 right-0 top-0"
      :style="{
        backdropFilter : `blur(${image.blur}px)`,
      }"
    ></div>
    <Transition v-if="image.image !== ''" name="global-background" @before-leave="clearOutgoingId">
      <template v-if="image.isVideo">
        <video
          id="__router__background-video"
          :key="image.key"
          :src="image.image"
          ref="video"
          muted
          loop
          class="absolute left-0 h-full w-full bg-center object-cover -z-10"
        >
          Your browser does not support the video tag.
        </video>
      </template>
      <Image
        v-else
        :key="image.key"
        :src="image.image"
        id="__router__background-image"
        alt="A custom layout background"
        class-names="absolute left-0 h-full w-full bg-center object-cover -z-10"
      />
    </Transition>
  </div>
</template>
