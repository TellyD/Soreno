/** Background work OMP reports to the agent as a custom message, outside any tool call. */

import { count, isObject, text, type Json } from "./agentConversationRecords";

export type AgentConversationBackgroundTask = {
  name: string;
  /** `output`: it printed a line the agent was waiting for. */
  outcome: "completed" | "failed" | "cancelled" | "output";
  exitCode: number | null;
  durationMs: number | null;
  output: string;
};

const NOTICE_TAGS = /^\s*<system-notice>\n?|\n?<\/system-notice>\s*$/g;
const JOB_HEADER =
  /^Background job [\s\S]*?Resume your work using the result below\.\s*\n/;

const objects = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isObject) : [];

/** The output of each of the jobs a notice reports, in order. */
function jobOutputs(body: string, jobIds: string[]) {
  const whole = [body.replace(JOB_HEADER, "")];
  if (jobIds.length < 2) return whole;
  const outputs: string[] = [];
  let start = 0;
  for (const [index, jobId] of jobIds.entries()) {
    // By id: a job's own output may hold a line that looks like a header.
    const header = body.indexOf(`\n── Job ${jobId} `, start);
    if (header < 0) return whole;
    if (index > 0) outputs.push(body.slice(start, header));
    const headerEnd = body.indexOf(" ──\n", header);
    // Stops on the line break, which the next header's search needs.
    start = headerEnd < 0 ? body.length : headerEnd + 3;
  }
  outputs.push(body.slice(start));
  return outputs.map((output) => output.replace(/^\n/, ""));
}

/** The tasks a custom message reports; null when it is not about background work. */
export function backgroundTasks(
  customType: unknown,
  value: unknown,
  content: string,
): AgentConversationBackgroundTask[] | null {
  const details = isObject(value) ? value : {};
  const body = content.replace(NOTICE_TAGS, "");
  switch (customType) {
    case "async-result": {
      // Older sessions wrote their one job inline.
      const jobs = Array.isArray(details.jobs)
        ? objects(details.jobs)
        : [details];
      const outputs = jobOutputs(
        body,
        jobs.map((job) => text(job.jobId)),
      );
      return jobs.map((job, index) => ({
        name: text(job.intent) || text(job.label) || text(job.jobId),
        outcome:
          job.status === "failed" || job.status === "cancelled"
            ? job.status
            : "completed",
        exitCode: count(job.exitCode),
        durationMs: count(job.durationMs),
        output: (outputs[index] ?? "").trimEnd(),
      }));
    }
    case "launch-completion": {
      const lines = body.split("\n");
      return objects(details.daemons).map((daemon, index) => {
        const exitCode = count(daemon.exitCode);
        const startedAt = count(daemon.startedAt);
        const exitedAt = count(daemon.exitedAt);
        return {
          name: text(daemon.key) || text(daemon.name),
          outcome:
            daemon.state === "failed" || exitCode ? "failed" : "completed",
          exitCode,
          durationMs:
            startedAt !== null && exitedAt !== null
              ? Math.max(0, exitedAt - startedAt)
              : null,
          output: lines[index] ?? "",
        };
      });
    }
    case "async-notify": {
      const reports = objects(details.reports);
      return reports.map((report) => ({
        name: text(report.id),
        outcome: "output",
        exitCode: null,
        durationMs: null,
        // The body also tells what OMP omitted, but not in a form to split by source.
        output:
          reports.length === 1
            ? body
            : Array.isArray(report.lines)
              ? report.lines.map(text).join("\n")
              : "",
      }));
    }
    default:
      return null;
  }
}
