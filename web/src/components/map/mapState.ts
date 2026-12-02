import type { ProjectEntry } from "../../lib/api";
import { clampScale, type Camera, type Point } from "./layout";

/**
 * 地图视图状态：相机、卡片坐标、折叠、聚焦与归档开关。
 * 与聊天/会话元信息分开存，坏数据一律回退默认值。
 */

export interface MapState {
  version: 1;
  camera: Camera;
  positions: Record<string, Point>;
  collapsed: string[];
  /** 被折叠轮次的会话 id：只剩一张摘要卡，展开后恢复原排列。 */
  folded: string[];
  focused: string | null;
  showArchived: boolean;
}

const PREFIX = "bitlink.map.v1:";

export function mapStateKey(project: ProjectEntry | null) {
  return project ? `${PREFIX}${project.data_dir}` : "";
}

export function defaultMapState(): MapState {
  return {
    version: 1,
    camera: { x: 40, y: 40, scale: 1 },
    positions: {},
    collapsed: [],
    folded: [],
    focused: null,
    showArchived: false,
  };
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function pruneMapState(state: MapState, validIds?: Set<string>): MapState {
  const positions: Record<string, Point> = {};
  for (const [id, point] of Object.entries(state.positions)) {
    if (validIds && !validIds.has(id)) continue;
    if (point && finite(point.x) && finite(point.y)) positions[id] = { x: point.x, y: point.y };
  }
  const collapsed = state.collapsed.filter((id) => !validIds || validIds.has(id));
  const folded = state.folded.filter((id) => !validIds || validIds.has(id));
  const focused = state.focused && (!validIds || validIds.has(state.focused)) ? state.focused : null;
  return {
    version: 1,
    camera: {
      x: finite(state.camera?.x) ? state.camera.x : 40,
      y: finite(state.camera?.y) ? state.camera.y : 40,
      scale: clampScale(state.camera?.scale ?? 1),
    },
    positions,
    collapsed,
    folded,
    focused,
    showArchived: state.showArchived === true,
  };
}

export function loadMapState(project: ProjectEntry | null, validIds?: Set<string>): MapState {
  const key = mapStateKey(project);
  if (!key) return defaultMapState();
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return defaultMapState();
    const parsed = JSON.parse(raw) as Partial<MapState>;
    if (parsed.version !== 1) return defaultMapState();
    const state: MapState = {
      version: 1,
      camera: parsed.camera && finite(parsed.camera.x) && finite(parsed.camera.y)
        ? { x: parsed.camera.x, y: parsed.camera.y, scale: clampScale(parsed.camera.scale) }
        : defaultMapState().camera,
      positions: parsed.positions && typeof parsed.positions === "object" ? parsed.positions : {},
      collapsed: Array.isArray(parsed.collapsed) ? parsed.collapsed.filter((id): id is string => typeof id === "string") : [],
      folded: Array.isArray(parsed.folded) ? parsed.folded.filter((id): id is string => typeof id === "string") : [],
      focused: typeof parsed.focused === "string" ? parsed.focused : null,
      showArchived: parsed.showArchived === true,
    };
    return pruneMapState(state, validIds);
  } catch {
    return defaultMapState();
  }
}

export function saveMapState(project: ProjectEntry | null, state: MapState) {
  const key = mapStateKey(project);
  if (!key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch {
    /* 配额不足时不持久化布局，地图仍可继续用 */
  }
}
