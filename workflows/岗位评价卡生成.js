"use strict";

const { runStandaloneAgent } = require("../agents/orchestrator");

async function generateJobCriteria({
  llmClient,
  description,
  knowledgeDocuments = [],
  retrievedContext = null,
}) {
  const result = await runStandaloneAgent({
    agentId: "job-card",
    llmClient,
    knowledgeDocuments,
    input: {
      description,
      retrievedContext,
    },
  });
  if (result.status === "failed" || result.status === "blocked" || !result.artifact) {
    throw result.trace[0]?.error || "岗位评价卡 Agent 未产出结果";
  }
  return result.artifact;
}

module.exports = { generateJobCriteria };
