"use strict";

const jobCard = require("./岗位评价卡Agent/岗位评价卡Agent");
const resumeStructure = require("./简历结构化Agent/简历结构化Agent");
const evidenceMatching = require("./岗位证据匹配Agent/岗位证据匹配Agent");
const evidenceAudit = require("./证据审计Agent/证据审计Agent");
const candidateSummary = require("./候选人摘要Agent/候选人摘要Agent");
const interviewSummary = require("./对话摘要Agent/对话摘要Agent");

const AGENTS = Object.freeze([
  jobCard,
  resumeStructure,
  evidenceMatching,
  evidenceAudit,
  candidateSummary,
  interviewSummary,
]);

module.exports = { AGENTS };
