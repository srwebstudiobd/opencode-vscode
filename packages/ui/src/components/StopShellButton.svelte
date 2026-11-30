<script lang="ts">
  import { onDestroy } from "svelte"
  import { useStore } from "../context"
  import Codicon from "./Codicon.svelte"

  /**
   * Stops one running shell command (the server removes its shell). The agent's turn goes on: its tool call ends as
   * "stopped" and it can try something else. Like the worker Stop there is no confirmation. A second click is ignored
   * while the request is in flight: the button stays disabled until the command is no longer running, an error shows
   * up, or `GIVE_UP_MS` passed.
   * `icon`: a small square button for the tool row; `label`: a text button for the terminal block's bar.
   */
  let { shellID, running, variant = "icon" }: { shellID: string; running: boolean; variant?: "icon" | "label" } = $props()
  const GIVE_UP_MS = 10_000
  const store = useStore()
  let pending = $state(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  function stop(e: MouseEvent) {
    e.stopPropagation()
    if (pending || !running) return
    pending = true
    store.dispatch({ type: "stopShell", shellID })
    clearTimeout(timer)
    timer = setTimeout(() => (pending = false), GIVE_UP_MS)
  }
  $effect(() => {
    if (!running || store.state?.error) {
      pending = false
      clearTimeout(timer)
    }
  })
  onDestroy(() => clearTimeout(timer))
</script>

{#if variant === "label"}
  <button class="act" disabled={pending} onclick={stop} aria-label="Stop command" title="Stop this command (the agent keeps going)">
    <Codicon name={pending ? "loading" : "debug-stop"} spin={pending} /><span>{pending ? "Stopping…" : "Stop"}</span>
  </button>
{:else}
  <button class="ico muted" disabled={pending} onclick={stop} aria-label="Stop command" title="Stop this command (the agent keeps going)">
    <Codicon name={pending ? "loading" : "debug-stop"} spin={pending} />
  </button>
{/if}

<style>
  .ico {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--oc-hit, 24px);
    min-height: var(--oc-hit, 24px);
    border-radius: 4px;
  }
  .ico:hover:not(:disabled) {
    color: var(--oc-error);
    background: var(--oc-hover);
  }
  .act {
    display: inline-flex;
    align-items: center;
    gap: 0.3em;
    padding: 0.1em 0.45em;
    border-radius: 4px;
    color: var(--oc-muted);
    white-space: nowrap;
  }
  .act:hover:not(:disabled) {
    color: var(--oc-error);
    background: var(--oc-hover);
  }
  button:disabled {
    cursor: default;
  }
</style>
