"use strict";

const { normalizeCriteria } = require("../lib/screening");
const { redactResumeForLlm, verifyAiAnalysis } = require("../lib/evidence");
const { verifyInterviewAnalysis } = require("../lib/interview-analysis");
const { auditEvidence } = require("../lib/audit");
const { retrieveKnowledge } = require("../knowledge/retriever");

function createAgentTools({
  llmClient = null,
  knowledgeDocuments = [],
} = {}) {
  return {
    "llm.json": async ({
      system,
      user,
      maxTokens = 2_000,
      temperature = 0.1,
      signal,
    }) => {
      if (!llmClient?.configured) throw new Error("LLM 未配置");
      return llmClient.completeJson({
        system,
        user,
        maxTokens,
        temperature,
        signal,
      });
    },
    "resume.redact": async ({ text, candidateName = "" }) => (
      redactResumeForLlm(text, candidateName)
    ),
    "criteria.normalize": async ({ criteria }) => normalizeCriteria(criteria),
    "evidence.verify": async ({ analysis, candidate, criteria }) => (
      verifyAiAnalysis(analysis, candidate, criteria)
    ),
    "evidence.audit": async ({ candidate, criteria, verified, profile }) => (
      auditEvidence({ candidate, criteria, verified, profile })
    ),
    "interview.verify": async ({ analysis, answers, criteria }) => (
      verifyInterviewAnalysis(analysis, answers, criteria)
    ),
    "knowledge.retrieve": async ({ query, limit = 6 }) => (
      retrieveKnowledge(knowledgeDocuments, query, { limit })
    ),
  };
}

module.exports = { createAgentTools };
