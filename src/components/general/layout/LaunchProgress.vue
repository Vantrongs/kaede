<script setup lang="ts">
import { computed, inject } from "vue";

import { LaunchStatesContextKey } from "@/constants/application.ts";
import { LaunchStatus } from "@/constants/launcher.ts";
import Instances from "@/lib/instances";
import { globalStates } from "@/states/global.ts";
import type {
  LauncherStatusesType,
  WrappedInstanceLauncherStatusesType,
} from "@/types/launcher/launch/launch-status.type.ts";
import type { CurrentInstanceType } from "@/types/launcher/meta/current-instance.type.ts";

import LaunchDownloads from "./LaunchDownloads.vue";

const progressLimit: number = 90;
const instanceStatuses = inject<WrappedInstanceLauncherStatusesType>(LaunchStatesContextKey);
const currentInstance = computed((): CurrentInstanceType => (
  Instances.findCurrent(globalStates.selected.currentInstance)
));
const statuses = computed((): LauncherStatusesType | undefined => {
  const instanceId: string | undefined = currentInstance?.value?.id;

  if (instanceId === undefined || instanceStatuses === undefined) {
    return undefined;
  }

  return instanceStatuses[instanceId];
});
const progress = computed<number>((oldValue: number | undefined): number => {
  if (statuses.value === undefined || statuses.value.launching === 0) {
    return 0;
  }

  if (!oldValue) {
    return statuses.value.current === LaunchStatus.General.Starting
      ? 10
      : (
        statuses.value.current === LaunchStatus.General.Success
          ? 100
          : 0
      );
  }

  switch (statuses.value.current) {
    case LaunchStatus.General.Starting: {
      return 10;
    }
    case LaunchStatus.PatchIndex.Success:
    case LaunchStatus.PatchMetadata.Success:
    case LaunchStatus.AssetIndex.Success:
    case LaunchStatus.AssetObjects.Success:
    case LaunchStatus.Libraries.Success:
    case LaunchStatus.Logging.Success:
    case LaunchStatus.Client.Success: {
      return Math.min(oldValue + 15, progressLimit);
    }
    case LaunchStatus.General.Success: {
      return 100;
    }
    default: {
      return oldValue;
    }
  }
});
</script>

<template>
  <LaunchDownloads v-if="statuses?.downloads" :statuses="statuses" />
  <div
    v-if="progress > 0"
    id="__layout__launch-progress-bar-text"
    class="absolute bottom-0 left-[-50%] z-6500 block h-1 w-full rounded-r-md bg-white transition-[transform]"
    :style="{
        transform: `scaleX(${progress * 2}%)`,
      }"
  ></div>
</template>
