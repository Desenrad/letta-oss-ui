/**
 * The agent as a small status badge beside the model selector: the robot icon
 * keeps its light-blue base color whenever a model is loaded, dims grey when
 * no model is loaded, and glows/pulses cyan only while the agent is working.
 */
export function AgentStatusIcon({ running, loaded }: { running: boolean; loaded: boolean }) {
  const state = running ? "is-running" : loaded ? "is-loaded" : "is-unloaded";
  return (
    <img
      src="/agent-icon.png"
      alt={running ? "Agent working" : loaded ? "Model loaded, agent idle" : "No model loaded"}
      title={running ? "Agent working" : loaded ? "Model loaded - agent idle" : "No model loaded"}
      draggable={false}
      className={`agent-status-icon h-9 w-9 shrink-0 select-none ${state}`}
    />
  );
}
