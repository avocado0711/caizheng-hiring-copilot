"use strict";

const metadata = Object.freeze({
  id: "audit",
  name: "证据审计 Agent",
  role: "校验引用、硬性条件、低置信度和信息缺口。",
  goal: "独立检查证据链完整性，并把风险写入可供人工复核的审计产物。",
  dependencies: ["criteria", "profile", "evidence"],
  produces: "audit",
  tools: ["evidence.audit"],
  maxAttempts: 1,
  timeoutMs: 30_000,
});

function selectInput(input = {}) {
  const profile = input.candidate?.profile || {};
  return {
    candidate: {
      profile: {
        email: profile.email || "",
        phone: profile.phone || "",
        yearsExperience: profile.yearsExperience ?? null,
      },
    },
  };
}

async function run({ input, blackboard, callTool, note }) {
  const criteriaArtifact = blackboard.read("criteria");
  const profile = blackboard.read("profile")?.profile || {};
  const evidence = blackboard.read("evidence");
  note("执行引用、硬门槛、置信度与字段冲突审计");
  const audit = await callTool("evidence.audit", {
    candidate: input.candidate || {},
    criteria: criteriaArtifact?.criteria || [],
    verified: { criteria: evidence?.criteria || [] },
    profile,
  });
  return {
    status: "completed",
    artifact: audit,
  };
}

module.exports = { metadata, run, selectInput };
