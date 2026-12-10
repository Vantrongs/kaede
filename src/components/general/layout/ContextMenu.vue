<script setup lang="ts">
import ContextMenuBody from "./ContextMenuBody.vue";

defineProps<{
  "opened": boolean;
  "x"     : number;
  "y"     : number;
}>();
</script>

<template>
  <Transition name="pop" mode="out-in">
    <ContextMenuBody v-if="opened" :x="x" :y="y" />
  </Transition>
</template>
