"use strict";

const { performance } = require("node:perf_hooks");

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMetadata(agent) {
  const metadata = agent?.metadata || {};
  if (!metadata.id) throw new Error("Agent 缺少 metadata.id");
  if (!metadata.produces) throw new Error(`Agent ${metadata.id} 缺少 metadata.produces`);
  return Object.freeze({
    id: String(metadata.id),
    name: String(metadata.name || metadata.id),
    role: String(metadata.role || ""),
    goal: String(metadata.goal || metadata.role || ""),
    dependencies: Object.freeze([...(metadata.dependencies || [])].map(String)),
    produces: String(metadata.produces),
    tools: Object.freeze([...(metadata.tools || [])].map(String)),
    maxAttempts: Math.max(1, Number(metadata.maxAttempts) || 1),
    timeoutMs: Math.max(1_000, Number(metadata.timeoutMs) || 180_000),
    optional: Boolean(metadata.optional),
  });
}

class AgentBlackboard {
  constructor(seedArtifacts = {}) {
    this.artifacts = new Map();
    this.versions = new Map();
    this.events = [];
    this.revision = 0;
    for (const [key, value] of Object.entries(seedArtifacts)) {
      this.write("runtime-seed", key, value, { seeded: true });
    }
  }

  has(key) {
    return this.artifacts.has(key);
  }

  read(key) {
    if (!this.artifacts.has(key)) return null;
    return clone(this.artifacts.get(key));
  }

  write(agentId, key, value, details = {}) {
    const version = (this.versions.get(key) || 0) + 1;
    this.artifacts.set(key, clone(value));
    this.versions.set(key, version);
    this.revision += 1;
    this.events.push({
      type: "artifact_written",
      agentId,
      key,
      version,
      revision: this.revision,
      at: new Date().toISOString(),
      ...details,
    });
    return { key, version, revision: this.revision };
  }

  createView(allowedKeys) {
    const allowed = new Set(allowedKeys);
    return {
      has: (key) => this.has(key),
      read: (key) => {
        if (!allowed.has(key)) throw new Error(`Agent 无权读取黑板产物：${key}`);
        return this.read(key);
      },
      list: () => [...allowed].filter((key) => this.has(key)),
    };
  }

  toJSON() {
    return {
      revision: this.revision,
      artifacts: Object.fromEntries(this.artifacts),
      versions: Object.fromEntries(this.versions),
      events: clone(this.events),
    };
  }
}

function createTraceEntry(metadata) {
  return {
    id: metadata.id,
    name: metadata.name,
    role: metadata.role,
    goal: metadata.goal,
    dependencies: [...metadata.dependencies],
    produces: metadata.produces,
    tools: [...metadata.tools],
    status: "queued",
    attempts: 0,
    maxAttempts: metadata.maxAttempts,
    durationMs: null,
    startedAt: null,
    finishedAt: null,
    error: "",
    events: [],
  };
}

function cloneTrace(trace) {
  return trace.map((item) => ({
    ...item,
    dependencies: [...item.dependencies],
    tools: [...item.tools],
    events: item.events.map((event) => ({ ...event })),
  }));
}

function withTimeout(promise, timeoutMs, signal) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Agent 执行超时（${timeoutMs}ms）`)), timeoutMs);
      if (signal) {
        const abort = () => reject(new Error("Agent 已取消"));
        signal.addEventListener("abort", abort, { once: true });
      }
    }),
  ]).finally(() => clearTimeout(timer));
}

class AgentRuntime {
  constructor({ agents = [], tools = {}, onUpdate = null } = {}) {
    this.agents = new Map();
    this.tools = new Map(Object.entries(tools));
    this.onUpdate = onUpdate;
    for (const agent of agents) this.register(agent);
  }

  register(agent) {
    const metadata = normalizeMetadata(agent);
    if (typeof agent.run !== "function") throw new Error(`Agent ${metadata.id} 缺少 run()`);
    if (this.agents.has(metadata.id)) throw new Error(`Agent ${metadata.id} 重复注册`);
    for (const toolName of metadata.tools) {
      if (!this.tools.has(toolName)) {
        throw new Error(`Agent ${metadata.id} 引用了未注册工具：${toolName}`);
      }
    }
    this.agents.set(metadata.id, { ...agent, metadata });
    return this;
  }

  listAgents() {
    return [...this.agents.values()].map((agent) => ({
      ...agent.metadata,
      dependencies: [...agent.metadata.dependencies],
      tools: [...agent.metadata.tools],
    }));
  }

  async selectInputForAgent(agent, input) {
    if (typeof agent.selectInput === "function") {
      return clone((await agent.selectInput(clone(input))) || {});
    }
    return clone(input);
  }

  emit(trace, currentStage = null) {
    this.onUpdate?.({
      currentStage,
      trace: cloneTrace(trace),
    });
  }

  async executeAgent(id, {
    input = {},
    blackboard = new AgentBlackboard(),
    trace = [],
    allowMissingDependencies = false,
  } = {}) {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`未知 Agent：${id}`);
    const metadata = agent.metadata;
    const entry = trace.find((item) => item.id === id) || createTraceEntry(metadata);
    if (!trace.includes(entry)) trace.push(entry);

    if (blackboard.has(metadata.produces)) {
      entry.status = "skipped";
      entry.error = `黑板中已存在 ${metadata.produces}，无需重复生成`;
      entry.finishedAt = new Date().toISOString();
      this.emit(trace, id);
      return { status: "skipped", artifact: blackboard.read(metadata.produces), trace: entry };
    }

    const dependencyView = blackboard.createView(metadata.dependencies);
    if (!allowMissingDependencies) {
      const missing = metadata.dependencies.filter((key) => !blackboard.has(key));
      if (missing.length) {
        entry.status = "blocked";
        entry.error = `缺少依赖产物：${missing.join("、")}`;
        entry.finishedAt = new Date().toISOString();
        this.emit(trace, id);
        return { status: "blocked", artifact: null, trace: entry };
      }
    }

    const agentInput = await this.selectInputForAgent(agent, input);
    if (typeof agent.shouldRun === "function") {
      const shouldRun = await agent.shouldRun({
        input: clone(agentInput),
        artifacts: dependencyView,
      });
      if (!shouldRun) {
        entry.status = "skipped";
        entry.error = "当前输入不满足执行条件";
        entry.finishedAt = new Date().toISOString();
        this.emit(trace, id);
        return { status: "skipped", artifact: null, trace: entry };
      }
    }

    let lastError = null;
    for (let attempt = 1; attempt <= metadata.maxAttempts; attempt += 1) {
      entry.attempts = attempt;
      entry.status = "running";
      entry.startedAt ||= new Date().toISOString();
      entry.finishedAt = null;
      entry.error = "";
      this.emit(trace, id);
      const started = performance.now();
      const controller = new AbortController();
      const toolCalls = [];
      const context = {
        input: clone(agentInput),
        blackboard: dependencyView,
        attempt,
        maxAttempts: metadata.maxAttempts,
        signal: controller.signal,
        note: (message) => {
          entry.events.push({ type: "note", message: String(message).slice(0, 300), at: new Date().toISOString() });
        },
        callTool: async (name, args = {}) => {
          if (!metadata.tools.includes(name)) {
            throw new Error(`Agent ${id} 无权调用工具：${name}`);
          }
          const tool = this.tools.get(name);
          const callStarted = performance.now();
          try {
            const value = await tool({ ...args, signal: controller.signal });
            toolCalls.push({
              name,
              status: "completed",
              durationMs: Math.round(performance.now() - callStarted),
            });
            return value;
          } catch (error) {
            toolCalls.push({
              name,
              status: "failed",
              durationMs: Math.round(performance.now() - callStarted),
              error: String(error.message || error).slice(0, 300),
            });
            throw error;
          } finally {
            entry.toolCalls = toolCalls.map((item) => ({ ...item }));
            this.emit(trace, id);
          }
        },
      };

      try {
        const raw = await withTimeout(
          Promise.resolve(agent.run(context)),
          metadata.timeoutMs,
          controller.signal,
        );
        const result = raw?.artifact !== undefined
          ? raw
          : { artifact: raw, status: "completed" };
        if (result.status === "failed" || result.artifact == null) {
          throw result.error || new Error(`Agent ${id} 未返回产物`);
        }
        const write = blackboard.write(id, metadata.produces, result.artifact, {
          agentStatus: result.status || "completed",
        });
        entry.status = result.status === "fallback" ? "fallback" : "completed";
        entry.error = String(result.error || "").slice(0, 300);
        entry.finishedAt = new Date().toISOString();
        entry.durationMs = Math.round(performance.now() - started);
        entry.artifactVersion = write.version;
        this.emit(trace, id);
        return {
          status: entry.status,
          artifact: blackboard.read(metadata.produces),
          trace: entry,
        };
      } catch (error) {
        lastError = error;
        controller.abort();
        entry.error = String(error.message || error).slice(0, 300);
        entry.durationMs = Math.round(performance.now() - started);
        if (error.retryable === false) break;
        if (attempt < metadata.maxAttempts) {
          entry.status = "retrying";
          this.emit(trace, id);
          await wait(250 * (2 ** (attempt - 1)));
          continue;
        }
      }
    }

    if (typeof agent.fallback === "function") {
      try {
        const artifact = await agent.fallback({
          input: clone(agentInput),
          blackboard: dependencyView,
          error: lastError,
        });
        if (artifact != null) {
          const write = blackboard.write(id, metadata.produces, artifact, {
            agentStatus: "fallback",
          });
          entry.status = "fallback";
          entry.artifactVersion = write.version;
          entry.finishedAt = new Date().toISOString();
          this.emit(trace, id);
          return {
            status: "fallback",
            artifact: blackboard.read(metadata.produces),
            trace: entry,
            error: lastError,
          };
        }
      } catch (fallbackError) {
        entry.error = `${entry.error}；回退失败：${fallbackError.message}`.slice(0, 500);
      }
    }

    entry.status = "failed";
    entry.finishedAt = new Date().toISOString();
    this.emit(trace, id);
    return { status: "failed", artifact: null, trace: entry, error: lastError };
  }

  async runAgent(id, { input = {}, artifacts = {} } = {}) {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`未知 Agent：${id}`);
    const blackboard = new AgentBlackboard(artifacts);
    const trace = [createTraceEntry(agent.metadata)];
    this.emit(trace, "queued");
    const result = await this.executeAgent(id, {
      input,
      blackboard,
      trace,
      allowMissingDependencies: false,
    });
    return {
      agent: agent.metadata,
      status: result.status,
      artifact: result.artifact,
      trace,
      blackboard: blackboard.toJSON(),
    };
  }

  async runGraph({
    input = {},
    seedArtifacts = {},
    agentIds = null,
  } = {}) {
    const selectedIds = agentIds
      ? agentIds.map(String)
      : [...this.agents.keys()];
    for (const id of selectedIds) {
      if (!this.agents.has(id)) throw new Error(`未知 Agent：${id}`);
    }
    const blackboard = new AgentBlackboard(seedArtifacts);
    const trace = selectedIds.map((id) => createTraceEntry(this.agents.get(id).metadata));
    this.emit(trace, "queued");
    const pending = new Set(selectedIds);

    while (pending.size) {
      const ready = [];
      let progressed = false;

      for (const id of selectedIds) {
        if (!pending.has(id)) continue;
        const agent = this.agents.get(id);
        const entry = trace.find((item) => item.id === id);
        if (blackboard.has(agent.metadata.produces)) {
          entry.status = "skipped";
          entry.error = `黑板中已存在 ${agent.metadata.produces}`;
          entry.finishedAt = new Date().toISOString();
          pending.delete(id);
          progressed = true;
          this.emit(trace, id);
          continue;
        }

        const missing = agent.metadata.dependencies.filter((key) => !blackboard.has(key));
        if (missing.length) {
          if (agent.metadata.optional && typeof agent.shouldRun === "function") {
            const view = blackboard.createView(agent.metadata.dependencies);
            const agentInput = await this.selectInputForAgent(agent, input);
            const shouldRun = await agent.shouldRun({ input: clone(agentInput), artifacts: view });
            if (!shouldRun) {
              entry.status = "skipped";
              entry.error = "当前输入不满足执行条件";
              entry.finishedAt = new Date().toISOString();
              pending.delete(id);
              progressed = true;
              this.emit(trace, id);
              continue;
            }
          }
          if (agent.metadata.optional) {
            entry.status = "skipped";
            entry.error = `可选依赖缺失：${missing.join("、")}`;
            entry.finishedAt = new Date().toISOString();
            pending.delete(id);
            progressed = true;
            this.emit(trace, id);
          }
          continue;
        }

        if (typeof agent.shouldRun === "function") {
          const view = blackboard.createView(agent.metadata.dependencies);
          const agentInput = await this.selectInputForAgent(agent, input);
          const shouldRun = await agent.shouldRun({ input: clone(agentInput), artifacts: view });
          if (!shouldRun) {
            entry.status = "skipped";
            entry.error = "当前输入不满足执行条件";
            entry.finishedAt = new Date().toISOString();
            pending.delete(id);
            progressed = true;
            this.emit(trace, id);
            continue;
          }
        }
        ready.push(id);
      }

      if (ready.length) {
        progressed = true;
        for (const id of ready) pending.delete(id);
        await Promise.all(ready.map((id) => this.executeAgent(id, {
          input,
          blackboard,
          trace,
        })));
      }

      if (!ready.length && !progressed) {
        for (const id of pending) {
          const entry = trace.find((item) => item.id === id);
          entry.status = "blocked";
          entry.error = "依赖链未满足";
          entry.finishedAt = new Date().toISOString();
          this.emit(trace, id);
        }
        break;
      }
    }

    return {
      trace,
      blackboard: blackboard.toJSON(),
      artifact: (key) => blackboard.read(key),
      statuses: Object.fromEntries(trace.map((item) => [item.id, item.status])),
    };
  }
}

module.exports = {
  AgentBlackboard,
  AgentRuntime,
  createTraceEntry,
};
