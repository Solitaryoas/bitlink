import { beforeEach, describe, expect, it } from "vitest";

import type { ProjectEntry } from "../../lib/api";
import { defaultMapState, loadMapState, mapStateKey, pruneMapState, saveMapState } from "./mapState";

const project = { data_dir: "D:/data/demo", path: "D:/demo", name: "demo", tasks: [] } as unknown as ProjectEntry;

describe("mapState", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("读写往返保留相机、坐标、折叠与聚焦", () => {
    saveMapState(project, {
      version: 1,
      camera: { x: 12, y: 34, scale: 1.5 },
      positions: { "conv:default": { x: 8, y: 9 } },
      collapsed: ["conv:default"],
      folded: ["conv:default"],
      focused: "conv:default",
      showArchived: true,
    });
    expect(loadMapState(project)).toEqual({
      version: 1,
      camera: { x: 12, y: 34, scale: 1.5 },
      positions: { "conv:default": { x: 8, y: 9 } },
      collapsed: ["conv:default"],
      folded: ["conv:default"],
      focused: "conv:default",
      showArchived: true,
    });
  });

  it("旧状态没有 folded 时回退为空", () => {
    window.localStorage.setItem(
      mapStateKey(project),
      JSON.stringify({
        version: 1,
        camera: { x: 0, y: 0, scale: 1 },
        positions: {},
        collapsed: [],
        focused: null,
        showArchived: false,
      }),
    );
    expect(loadMapState(project).folded).toEqual([]);
  });

  it("坏 JSON 与错误版本回退默认值", () => {
    window.localStorage.setItem(mapStateKey(project), "{not-json");
    expect(loadMapState(project)).toEqual(defaultMapState());
    window.localStorage.setItem(mapStateKey(project), JSON.stringify({ version: 9 }));
    expect(loadMapState(project)).toEqual(defaultMapState());
  });

  it("按有效节点剔除失效坐标，并限制缩放范围", () => {
    const pruned = pruneMapState(
      {
        version: 1,
        camera: { x: 0, y: 0, scale: 99 },
        positions: {
          keep: { x: 1, y: 2 },
          drop: { x: 3, y: 4 },
          bad: { x: Number.NaN, y: 0 },
        } as never,
        collapsed: ["keep", "drop"],
        folded: ["keep", "drop"],
        focused: "drop",
        showArchived: false,
      },
      new Set(["keep"]),
    );
    expect(pruned.positions).toEqual({ keep: { x: 1, y: 2 } });
    expect(pruned.collapsed).toEqual(["keep"]);
    expect(pruned.folded).toEqual(["keep"]);
    expect(pruned.focused).toBeNull();
    expect(pruned.camera.scale).toBe(2);
  });
});
