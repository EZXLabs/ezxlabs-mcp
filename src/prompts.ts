/**
 * Prompts, shown by clients such as Claude Code as slash commands.
 *
 * @module
 */

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";

/** A prompt result: one user message with the given text. */
function message(text: string) {
  return { messages: [{ role: "user" as const, content: { type: "text" as const, text } }] };
}

/** Register every prompt on `server`. */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "check_setup",
    {
      title: "Check the EZXLabs MCP setup",
      description: "Check the keys, the balance and the available task types.",
      // An empty schema lists the prompt with `arguments: []`, as the Python version did.
      argsSchema: z.object({}),
    },
    () =>
      message(
        "Check that the EZXLabs MCP server is ready. Never ask me to paste a key.\n" +
          "1. Call get_balance. If it fails with NOT_CONFIGURED, tell me which environment " +
          "variable to add to this server's configuration.\n" +
          "2. Call list_task_types and summarize the CAPTCHA families available.\n" +
          "3. If the proxy_list_subscriptions tool exists, call it and summarize the active " +
          "subscriptions.\n" +
          "Report what works and what is missing in a short list.",
      ),
  );

  server.registerPrompt(
    "solve_captcha_on_page",
    {
      title: "Solve the CAPTCHA on a page",
      description: "Identify, solve and apply the CAPTCHA on a page with a browser tool.",
      argsSchema: z.object({
        url: z.string().describe("URL of the page with the CAPTCHA."),
        hints: z.string().optional().describe("Anything known about the CAPTCHA or the page."),
      }),
    },
    ({ url, hints }) => {
      const text =
        `Solve the CAPTCHA on ${url}. Use a browser tool, such as Playwright MCP, for the page ` +
        "and follow the EzCapSolver guide (get_guide, or the ezcapsolver://guide resource):\n" +
        "1. Identify the CAPTCHA and its task type.\n" +
        "2. Collect the parameters and check them with get_task_schema.\n" +
        "3. Call solve_task.\n" +
        "4. Apply the result in the same browser session, as binding_requirements says.\n" +
        "5. Confirm that the page accepted it; tell me if it did not.";
      return message(hints ? `${text}\nHints: ${hints}` : text);
    },
  );

  server.registerPrompt(
    "integrate_into_project",
    {
      title: "Add CAPTCHA solving to this project",
      description: "Write integration code with the official EzCapSolver SDK.",
      argsSchema: z.object({
        language: z.string().describe("python, go, javascript (TypeScript), rust or java."),
        task_type: z.string().optional().describe("Task type, if already known."),
      }),
    },
    ({ language, task_type }) => {
      const target = task_type ? `the ${task_type} task type` : "the CAPTCHA this project needs";
      return message(
        `Add CAPTCHA solving for ${target} to this ${language} project with the official ` +
          "EzCapSolver SDK.\n" +
          "1. If the task type is unknown, find it with list_task_types and get_guide.\n" +
          "2. Call get_task_schema for the parameters.\n" +
          "3. Call get_sdk_example for the official example and the install command, and " +
          "follow it instead of guessing the SDK API.\n" +
          "4. Read the API key from the EZCAPSOLVER_API_KEY environment variable; never " +
          "hard-code it.\n" +
          "5. Handle the SDK's errors, and keep the change small and consistent with the " +
          "project's style.",
      );
    },
  );

  server.registerPrompt(
    "diagnose_failure",
    {
      title: "Diagnose a failed task",
      description: "Explain an error code or check a task, then suggest a fix.",
      argsSchema: z.object({
        error_code_or_task_id: z
          .string()
          .describe("An error code such as ERROR_ZERO_BALANCE, or a task ID."),
      }),
    },
    ({ error_code_or_task_id }) =>
      message(
        `Diagnose this EzCapSolver failure: ${error_code_or_task_id}\n` +
          "- If it is an error code, call explain_error with it.\n" +
          "- If it is a task ID, call get_task_result with it.\n" +
          "Then read get_guide('troubleshooting'), and tell me the most likely cause and the " +
          "fix. Do not create new tasks while diagnosing.",
      ),
  );
}
