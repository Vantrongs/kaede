import { expect, test } from "bun:test";
import { computed, nextTick, shallowReactive, shallowRef } from "vue";

import { useLogSearch } from "@/composables/use-log-search.ts";
import type { LogBuffer } from "@/composables/use-log-stream.ts";
import { GeneralSettings } from "@/constants/launcher.ts";

import { createLogSink } from "./create-log-sink.ts";
import { parseLine } from "./parser.ts";
import { lineNumber, lineNumberWidth, overlaySearch, tokenize } from "./renderer.ts";

const columns = {
  "partsShown": { "time": true, "level": false, "target": false, "message": true },
  "partsSize" : { "time": 2, "level": 5, "target": 5 },
};

test("the gutter fits the cumulative line number and its padding", () => {
  const rows = [{ "raw": "", "index": 4 }, { "raw": "", "index": 42 }];

  expect(lineNumberWidth([])).toBe("6ch");
  expect(lineNumberWidth(rows)).toBe("6ch");
  expect(lineNumberWidth(rows, 1_000_000 - 42)).toBe("9ch");
});

test("short truncation markers fit their columns", () => {
  const line = parseLine({ "raw": "12:00 | INFO | launcher | message", "index": 0 });

  for (const width of [0, 1, 2]) {
    const partsSize = { ...columns.partsSize, "time": width };
    const tokens = tokenize(line, { ...columns, partsSize });

    expect(tokens.find(token => token.kind === "time")?.text ?? "").toBe(".".repeat(width));
  }
});

test("literal search highlights each bracket once and preserves selection on append", async () => {
  const list = [{ "raw": "[[[", "index": 0 }, { "raw": "[[", "index": 1 }];
  const lines = shallowRef({ list });
  const { status, utils, matchesByLine } = useLogSearch(computed(() => lines.value));

  status.searching = "[[";
  await nextTick();

  const tokens = tokenize(parseLine(list[0]), columns);
  const segments = overlaySearch(tokens, matchesByLine.value.get(0) ?? [], 0);

  expect(segments.map(segment => [segment.text, segment.state])).toEqual([
    ["[[", "current"], ["[", "found"],
  ]);

  const selected = utils.goTo(1.5);

  expect([selected?.charStart, selected?.charEnd]).toEqual([1, 3]);
  expect(overlaySearch(tokens, matchesByLine.value.get(0) ?? [], status.index)
    .map(segment => [segment.text, segment.state])).toEqual([["[", "found"], ["[[", "current"]]);

  list.push({ "raw": "[[A", "index": 2 });
  lines.value = { list };
  await nextTick();
  expect(status.matches.length).toBe(4);
  expect(selected).toBe(status.matches[status.index]);

  status.searching = "[a";
  await nextTick();
  expect(status.matches.map(match => match.lineIndex)).toEqual([2]);

  lines.value = { "list": [{ "raw": "replacement", "index": 0 }] };
  await nextTick();
  expect(status.matches).toHaveLength(0);
});

test("truncation dots are outside the searchable source span", () => {
  const line = parseLine({ "raw": "12:00 | INFO | launcher | message", "index": 0 });
  const tokens = tokenize(line, { ...columns, "partsSize": { ...columns.partsSize, "time": 4 } });
  const match = { "lineIndex": 0, "globalIndex": 0, "charStart": 0, "charEnd": 5 };

  expect(overlaySearch(tokens, [match], 0).filter(segment => segment.kind === "time")
    .map(segment => [segment.text, segment.state])).toEqual([["1", "current"], ["...", "none"]]);
});

test("instance trims preserve the selected occurrence and its displayed line number", async () => {
  const logs = shallowReactive<Record<string, LogBuffer>>({});
  const append = createLogSink(logs, "instance");
  const limit = GeneralSettings.Logs.LineLimit;
  const retained = Math.ceil(limit / 2);
  const removed = limit + 1 - retained;
  const initial = Array.from({ "length": limit }, (): string => "miss");

  initial[0] = initial[limit - 3] = initial[limit - 1] = "hit";
  append(initial);
  const rows = computed(() => {
    const { list, dropped } = logs.instance;

    return {
      "source": list, dropped,
      "list"  : list.flatMap((raw, index) => (raw === "hit" ? [{ raw, index }] : [])),
    };
  });
  const { status, utils } = useLogSearch(rows);

  status.searching = "hit";
  await nextTick();
  utils.goTo(2);
  function selectedLineNumber(): number | "" {
    const match = status.matches[status.index];

    return lineNumber(rows.value.list[match.lineIndex], rows.value.dropped);
  }

  expect(logs.instance.dropped).toBe(0);
  expect(selectedLineNumber()).toBe(limit - 1);
  append(["miss"]);
  await nextTick();

  expect(logs.instance.dropped).toBe(removed);
  expect(logs.instance.list).toHaveLength(retained);
  expect(status.index).toBe(1);
  expect(rows.value.list[1].index).toBe(limit - 1 - removed);
  expect(selectedLineNumber()).toBe(limit - 1);

  append(Array.from({ "length": removed }, () => "miss"));
  expect(logs.instance.dropped).toBe(2 * removed);
  expect(lineNumber(rows.value.list[0], rows.value.dropped)).toBe("");

  createLogSink(logs, "instance")(["fresh launch"]);
  append(["stale output"]);
  expect(logs.instance).toEqual({ "list": ["fresh launch"], "dropped": 0 });
});
