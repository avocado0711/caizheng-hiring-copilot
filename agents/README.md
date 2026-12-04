# Agent Modules

六个 Agent 注册到统一的依赖图运行时。每个 Agent 有独立目标、依赖、工具白名单、超时、重试和回退策略，并通过版本化黑板交换产物：

| 目录 | Agent | 职责 | 依赖 |
| --- | --- | --- | --- |
| `岗位评价卡Agent/岗位评价卡Agent.js` | 岗位评价卡 Agent | 从 JD 与知识库生成评价项并保留来源 | 无 |
| `简历结构化Agent/简历结构化Agent.js` | 简历结构化 Agent | 提取职位、年限、学历、地点、技能和工作经历 | 无 |
| `岗位证据匹配Agent/岗位证据匹配Agent.js` | 岗位证据匹配 Agent | 映射岗位证据、校验原文并修复无效引用 | `criteria`、`profile` |
| `证据审计Agent/证据审计Agent.js` | 证据审计 Agent | 校验原文、硬性条件、置信度和信息缺口 | `criteria`、`profile`、`evidence` |
| `候选人摘要Agent/候选人摘要Agent.js` | 候选人摘要 Agent | 只基于已审计证据生成客观摘要 | `criteria`、`profile`、`evidence`、`audit` |
| `对话摘要Agent/对话摘要Agent.js` | 对话摘要 Agent | 生成通话摘要，并识别经回答原文核验的岗位信号 | `criteria`、`interview` |

`runtime.js` 提供依赖图调度、并行执行、黑板版本、工具权限、超时和重试；`orchestrator.js` 负责组装运行时与对外用例，不包含具体 Agent 的业务规则。

## Agent 接口

每个目录统一导出元数据和执行函数：

```js
module.exports = {
  metadata: {
    id,
    name,
    goal,
    dependencies,
    produces,
    tools,
    maxAttempts,
    timeoutMs,
  },
  run: async ({ input, blackboard, callTool, note, attempt, maxAttempts }) => result,
  selectInput: (input) => minimalAgentInput,
  shouldRun: async ({ input, artifacts }) => true,
  fallback: async ({ input, blackboard, error }) => artifact,
};
```

`selectInput()` 为 Agent 提供最小输入视图；`run()` 通过 `callTool()` 调用白名单工具，只能读取声明的依赖产物。修改某个 Agent 时，只需更新对应目录和声明，不影响其他 Agent 或确定性评分代码。
