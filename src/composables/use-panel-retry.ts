import { nextTick, type Ref } from "vue";

export function usePanelRetry(
  container: Readonly<Ref<HTMLElement | null>>,
  focusResult: (panel: HTMLElement) => void,
): (event: MouseEvent, refetch: () => Promise<unknown>) => Promise<void> {
  return async (event, refetch) => {
    const panel = container.value;

    if (panel && panel.ownerDocument.activeElement === event.currentTarget) panel.focus();
    await refetch();
    await nextTick();
    if (panel && panel.ownerDocument.activeElement === panel) focusResult(panel);
  };
}
