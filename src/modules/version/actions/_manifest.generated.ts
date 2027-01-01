// AUTO-GENERATED —— 由 scripts/gen-actions.mjs 生成，勿手改。
//
// 收录本目录下所有继承 ActionBase 的类。**加一条 action = 新建一个文件 +
// 跑 `pnpm gen`**；模块的 index.ts 不需要改。
// 新鲜度由 tests/unit/action-registry.test.mjs 对账。

import type { ActionBase } from '../../../runtime/action-base.js';
import type { Container } from '../../../runtime/container.js';
import { VersionAbandonAction } from './version-abandon.js';
import { VersionBackAction } from './version-back.js';
import { VersionDoctorAction } from './version-doctor.js';
import { VersionDoneAction } from './version-done.js';
import { VersionExportAction } from './version-export.js';
import { VersionImportAction } from './version-import.js';
import { VersionInitAction } from './version-init.js';
import { VersionNewAction } from './version-new.js';
import { VersionNextAction } from './version-next.js';
import { VersionShowAction } from './version-show.js';
import { VersionStatusAction } from './version-status.js';
import { VersionSwitchAction } from './version-switch.js';
import { VersionTreeAction } from './version-tree.js';

/** 本模块的全部 action 类（容器按这个顺序建实例）。 */
export const ACTIONS: readonly (new (deps: Container) => ActionBase)[] = [
  VersionAbandonAction,
  VersionBackAction,
  VersionDoctorAction,
  VersionDoneAction,
  VersionExportAction,
  VersionImportAction,
  VersionInitAction,
  VersionNewAction,
  VersionNextAction,
  VersionShowAction,
  VersionStatusAction,
  VersionSwitchAction,
  VersionTreeAction,
];

// 再导出类本身：前端 apiclient 的返回类型从这里 type-only 引用（实现即契约）。
export { VersionAbandonAction };
export { VersionBackAction };
export { VersionDoctorAction };
export { VersionDoneAction };
export { VersionExportAction };
export { VersionImportAction };
export { VersionInitAction };
export { VersionNewAction };
export { VersionNextAction };
export { VersionShowAction };
export { VersionStatusAction };
export { VersionSwitchAction };
export { VersionTreeAction };
