// 版本模块：分支即版本 + 依赖树 + git 展示与加载。
//
// 模块形状（与模板其它模块一致）：
//   actions/<名>.ts           声明（@action 元数据）、契约（zod schema）与实现同文件
//   actions/_manifest.generated.ts   codegen 产物：收进本目录所有 ActionBase 子类
//   index.ts（本文件）只做装配：模块元信息 + 用容器把清单里的类建成 action
//
// 业务实现在同目录的 service.ts（写）/ ops.ts（读与导入导出）/ inspect.ts（树 × git 摘要与单版本加载）/
// doctor.ts（体检）；依赖树数学在 tree.ts，git 出口在 git.ts，完整说明书在 guide.ts。
import { ModuleBase } from '../../runtime/types/module.js';
import { zodActionsOf } from '../../runtime/action-decorator.js';
import type { ZodBoundAction } from '../../runtime/action-decorator.js';
import { container } from '../../runtime/container.js';
import type { Container } from '../../runtime/container.js';
import { ACTIONS } from './actions/_manifest.generated.js';

export class VersionModule extends ModuleBase {
  override readonly id = 'version';
  override readonly title = '版本树';
  override readonly order = 10;

  // actions 在构造期组装（依赖要先就绪），故用确定赋值断言而非字段初始化器。
  override readonly actions!: ZodBoundAction[];

  constructor(c: Container = container) {
    super();
    this.actions = ACTIONS.flatMap((Cls) => zodActionsOf(c.create(Cls)));
  }
}

export const versionModule = new VersionModule();
