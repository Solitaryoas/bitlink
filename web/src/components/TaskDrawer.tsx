/**
 * 兼容壳：整页详情已取代抽屉展示形态（见 TaskDetail.tsx）。
 *
 * 保留这个文件名只为不打断既有的 `import { TaskDrawer } from "./components/TaskDrawer"`；
 * 它现在就是 TaskDetail 的同义词，props 完全一致（project / taskId / onClose）。
 */
export { TaskDetail as TaskDrawer } from "./TaskDetail";
