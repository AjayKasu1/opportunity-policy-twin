import { handleDataGateway } from "./data-gateway";

export { SessionBudget } from "./session-budget";
export { CompilerBudget } from "./compiler-budget";
export { ResearchAgent, ResearchExecutionWorkflow } from "./research-agent";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await handleDataGateway(request, env);
    return response ?? new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
