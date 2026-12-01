/**
 * Material Icon Theme 图标映射。
 *
 * 图标资源直接取自 npm 包 `material-icon-theme`（MIT），与 VS Code 里
 * 看到的一致；Vite 会把小于 4KB 的 SVG 内联成 data URI，不额外发请求。
 */
import fileIcon from "material-icon-theme/icons/file.svg?url&no-inline";
import folderIcon from "material-icon-theme/icons/folder.svg?url&no-inline";
import folderOpenIcon from "material-icon-theme/icons/folder-open.svg?url&no-inline";
import typescriptIcon from "material-icon-theme/icons/typescript.svg?url&no-inline";
import reactTsIcon from "material-icon-theme/icons/react_ts.svg?url&no-inline";
import javascriptIcon from "material-icon-theme/icons/javascript.svg?url&no-inline";
import reactIcon from "material-icon-theme/icons/react.svg?url&no-inline";
import pythonIcon from "material-icon-theme/icons/python.svg?url&no-inline";
import cssIcon from "material-icon-theme/icons/css.svg?url&no-inline";
import sassIcon from "material-icon-theme/icons/sass.svg?url&no-inline";
import lessIcon from "material-icon-theme/icons/less.svg?url&no-inline";
import htmlIcon from "material-icon-theme/icons/html.svg?url&no-inline";
import jsonIcon from "material-icon-theme/icons/json.svg?url&no-inline";
import markdownIcon from "material-icon-theme/icons/markdown.svg?url&no-inline";
import yamlIcon from "material-icon-theme/icons/yaml.svg?url&no-inline";
import tomlIcon from "material-icon-theme/icons/toml.svg?url&no-inline";
import settingsIcon from "material-icon-theme/icons/settings.svg?url&no-inline";
import consoleIcon from "material-icon-theme/icons/console.svg?url&no-inline";
import powershellIcon from "material-icon-theme/icons/powershell.svg?url&no-inline";
import svgIcon from "material-icon-theme/icons/svg.svg?url&no-inline";
import imageIcon from "material-icon-theme/icons/image.svg?url&no-inline";
import documentIcon from "material-icon-theme/icons/document.svg?url&no-inline";
import lockIcon from "material-icon-theme/icons/lock.svg?url&no-inline";
import databaseIcon from "material-icon-theme/icons/database.svg?url&no-inline";
import rustIcon from "material-icon-theme/icons/rust.svg?url&no-inline";
import goIcon from "material-icon-theme/icons/go.svg?url&no-inline";
import javaIcon from "material-icon-theme/icons/java.svg?url&no-inline";
import kotlinIcon from "material-icon-theme/icons/kotlin.svg?url&no-inline";
import cIcon from "material-icon-theme/icons/c.svg?url&no-inline";
import cppIcon from "material-icon-theme/icons/cpp.svg?url&no-inline";
import hIcon from "material-icon-theme/icons/h.svg?url&no-inline";
import xmlIcon from "material-icon-theme/icons/xml.svg?url&no-inline";
import vueIcon from "material-icon-theme/icons/vue.svg?url&no-inline";
import svelteIcon from "material-icon-theme/icons/svelte.svg?url&no-inline";
import tuneIcon from "material-icon-theme/icons/tune.svg?url&no-inline";
import dockerIcon from "material-icon-theme/icons/docker.svg?url&no-inline";
import protoIcon from "material-icon-theme/icons/proto.svg?url&no-inline";
import graphqlIcon from "material-icon-theme/icons/graphql.svg?url&no-inline";
import pdfIcon from "material-icon-theme/icons/pdf.svg?url&no-inline";
import zipIcon from "material-icon-theme/icons/zip.svg?url&no-inline";
import nodejsIcon from "material-icon-theme/icons/nodejs.svg?url&no-inline";
import pnpmIcon from "material-icon-theme/icons/pnpm.svg?url&no-inline";
import tsconfigIcon from "material-icon-theme/icons/tsconfig.svg?url&no-inline";
import readmeIcon from "material-icon-theme/icons/readme.svg?url&no-inline";
import gitIcon from "material-icon-theme/icons/git.svg?url&no-inline";
import viteIcon from "material-icon-theme/icons/vite.svg?url&no-inline";

export const FOLDER_ICON = folderIcon;
export const FOLDER_OPEN_ICON = folderOpenIcon;

const EXTENSION_ICONS: Record<string, string> = {
  ts: typescriptIcon,
  tsx: reactTsIcon,
  js: javascriptIcon,
  jsx: reactIcon,
  mjs: javascriptIcon,
  cjs: javascriptIcon,
  py: pythonIcon,
  css: cssIcon,
  scss: sassIcon,
  less: lessIcon,
  html: htmlIcon,
  htm: htmlIcon,
  json: jsonIcon,
  md: markdownIcon,
  mdx: markdownIcon,
  yml: yamlIcon,
  yaml: yamlIcon,
  toml: tomlIcon,
  ini: settingsIcon,
  cfg: settingsIcon,
  conf: settingsIcon,
  sh: consoleIcon,
  bash: consoleIcon,
  bat: consoleIcon,
  cmd: consoleIcon,
  ps1: powershellIcon,
  svg: svgIcon,
  png: imageIcon,
  jpg: imageIcon,
  jpeg: imageIcon,
  gif: imageIcon,
  webp: imageIcon,
  ico: imageIcon,
  bmp: imageIcon,
  txt: documentIcon,
  log: documentIcon,
  lock: lockIcon,
  sql: databaseIcon,
  db: databaseIcon,
  sqlite: databaseIcon,
  rs: rustIcon,
  go: goIcon,
  java: javaIcon,
  kt: kotlinIcon,
  kts: kotlinIcon,
  c: cIcon,
  cpp: cppIcon,
  cc: cppIcon,
  hpp: hIcon,
  h: hIcon,
  xml: xmlIcon,
  vue: vueIcon,
  svelte: svelteIcon,
  env: tuneIcon,
  proto: protoIcon,
  graphql: graphqlIcon,
  gql: graphqlIcon,
  pdf: pdfIcon,
  zip: zipIcon,
  tar: zipIcon,
  gz: zipIcon,
};

const NAME_ICONS: Record<string, string> = {
  "package.json": nodejsIcon,
  "package-lock.json": nodejsIcon,
  "pnpm-lock.yaml": pnpmIcon,
  "pnpm-workspace.yaml": pnpmIcon,
  "tsconfig.json": tsconfigIcon,
  "vite.config.ts": viteIcon,
  "readme.md": readmeIcon,
  ".gitignore": gitIcon,
  ".gitattributes": gitIcon,
  ".gitmodules": gitIcon,
  dockerfile: dockerIcon,
  "docker-compose.yml": dockerIcon,
  "docker-compose.yaml": dockerIcon,
};

/** 按文件路径给出 Material Icon Theme 图标地址；认不出时回落到通用文件图标。 */
export function fileIconUrl(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const name = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  const byName = NAME_ICONS[name];
  if (byName) return byName;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return fileIcon;
  return EXTENSION_ICONS[name.slice(dot + 1)] ?? fileIcon;
}
