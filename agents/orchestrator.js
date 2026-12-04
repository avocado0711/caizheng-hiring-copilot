"use strict";

const { criteriaSignature, normalizeCriteria } = require("../lib/screening");
const { sumUsage } = require("../lib/evidence");
const { AgentRuntime, createTraceEntry } = require("./runtime");
const { createAgentTools } = require("./tool-registry");
const { AGENTS } = require("./registry");

const AGENT_PIPELINE_VERSION = 3;
const AGENT_IDS = Object.freeze(AGENTS.map((agent) => agent.metadata.id));

function listAgentDefinitions() {
  return AGENTS.map((agent) => ({
    ...agent.metadata,
    dependencies: [...agent.metadata.dependencies],
    tools: [...agent.metadata.tools],
  }));
}

function createAgentTrace(agentIds = AGENT_IDS) {
  const byId = new Map(AGENTS.map((agent) => [agent.metadata.id, agent]));
  return agentIds.map((id) => createTraceEntry(byId.get(id).metadata));
}

function createHiringRuntime({
  llmClient = null,
  knowledgeDocuments = [],
  onUpdate = null,
} = {}) {
  return new AgentRuntime({
    agents: AGENTS,
    tools: createAgentTools({ llmClient, knowledgeDocuments }),
    onUpdate,
  });
}

function collectUsage(artifacts) {
  return sumUsage([
    artifacts.criteria?.usage,
    artifacts.profile?.usage,
    artifacts.evidence?.usage,
    artifacts.summary?.usage,
    artifacts["interview-analysis"]?.usage,
  ]);
}

async function runScreeningAgents({
  llmClient,
  candidate,
  criteria,
  deterministicProfile = {},
  onUpdate = null,
}) {
  if (!llmClient?.configured) {
    return {
      skipped: true,
      trace: createAgentTrace(),
      error: "LLM 未配置",
    };
  }

  const runtime = createHiringRuntime({ llmClient, onUpdate });
  const graph = await runtime.runGraph({
    input: {
      candidate,
      deterministicProfile,
    },
    seedArtifacts: {
      criteria: {
        schemaVersion: 1,
        source: "locked-job-card",
        criteria: normalizeCriteria(criteria),
      },
    },
    agentIds: AGENT_IDS,
  });
  const artifacts = graph.blackboard.artifacts;
  const profileArtifact = artifacts.profile || {};
  const evidenceArtifact = artifacts.evidence || {};
  const auditArtifact = artifacts.audit || null;
  const summaryArtifact = artifacts.summary || {};
  const evidenceTrace = graph.trace.find((item) => item.id === "evidence");
  const failed = !evidenceArtifact || ["failed", "blocked"].includes(evidenceTrace?.status);
  const degradedAgents = graph.trace
    .filter((item) => ["fallback", "failed", "blocked"].includes(item.status))
    .map((item) => ({
      id: item.id,
      name: item.name,
      status: item.status,
      error: item.error || "",
    }));
  return {
    skipped: false,
    failed,
    error: failed ? evidenceTrace?.error || "证据匹配 Agent 未产出可用结果" : null,
    profile: profileArtifact.profile || {},
    criteria: evidenceArtifact.criteria || [],
    summary: summaryArtifact.summary || "",
    audit: auditArtifact || {
      status: "attention",
      issues: ["证据审计 Agent 未产生结果"],
      verifiedCount: 0,
      rejectedCount: 0,
    },
    workHistory: profileArtifact.workHistory || [],
    structureNotes: profileArtifact.notes || [],
    trace: graph.trace,
    statuses: graph.statuses,
    degraded: degradedAgents.length > 0,
    degradedAgents,
    model: evidenceArtifact.model || profileArtifact.model || llmClient.model,
    usage: collectUsage(artifacts),
    criteriaSignature: criteriaSignature(criteria),
    blackboard: {
      revision: graph.blackboard.revision,
      versions: graph.blackboard.versions,
      events: graph.blackboard.events,
    },
  };
}

async function runStandaloneAgent({
  agentId,
  llmClient = null,
  knowledgeDocuments = [],
  input = {},
  artifacts = {},
  onUpdate = null,
}) {
  const runtime = createHiringRuntime({ llmClient, knowledgeDocuments, onUpdate });
  return runtime.runAgent(agentId, { input, artifacts });
}

async function runAgentGraph({
  llmClient = null,
  knowledgeDocuments = [],
  input = {},
  artifacts = {},
  agentIds = null,
  onUpdate = null,
}) {
  const runtime = createHiringRuntime({ llmClient, knowledgeDocuments, onUpdate });
  return runtime.runGraph({
    input,
    seedArtifacts: artifacts,
    agentIds,
  });
}

module.exports = {
  AGENT_IDS,
  AGENT_PIPELINE_VERSION,
  createAgentTrace,
  createHiringRuntime,
  listAgentDefinitions,
  runAgentGraph,
  runScreeningAgents,
  runStandaloneAgent,
};
