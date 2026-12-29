import { useRef, useState } from 'react';
import { callTool } from './transport.mjs';

const examples = {
  task_summary: { view: 'all' },
  task_list: { view: 'mine', limit: 3 },
  task_search: { query: 'trail', limit: 3 },
  task_get: { task: 'T-1' },
};

export function McpExample() {
  const dialog = useRef(null);
  const [tool, setTool] = useState('task_summary');
  const [input, setInput] = useState(JSON.stringify(examples.task_summary, null, 2));
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const args = JSON.parse(input);
      const result = await callTool(tool, args);
      setOutput(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
    } catch (error) {
      setOutput(
        error instanceof SyntaxError
          ? 'Check that your arguments are valid JSON.'
          : 'Could not run this example. Check the arguments and try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOutput('');
          dialog.current.showModal();
        }}
      >
        Try MCP
      </button>
      <dialog className="trial-tools" ref={dialog} aria-labelledby="tool-heading">
        <div className="trial-heading">
          <h2 id="tool-heading">Try an MCP tool</h2>
          <button type="button" onClick={() => dialog.current.close()}>
            Close
          </button>
        </div>
        <p>
          Run a read-only tool as the sample Agent. It sees shared projects in this tab. No AI
          service or external connection is involved.
        </p>
        <form onSubmit={run}>
          <label>
            Tool
            <select
              disabled={busy}
              value={tool}
              onChange={(event) => {
                const name = event.target.value;
                setTool(name);
                setInput(JSON.stringify(examples[name], null, 2));
                setOutput('');
              }}
            >
              {Object.keys(examples).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            Arguments (JSON)
            <textarea
              value={input}
              disabled={busy}
              onChange={(event) => setInput(event.target.value)}
              rows={4}
              spellCheck={false}
              maxLength={2000}
            />
          </label>
          <div className="trial-heading">
            <button type="submit" disabled={busy}>
              {busy ? 'Running…' : 'Run tool'}
            </button>
            <a href="/docs/mcp" target="_blank" rel="noopener noreferrer">
              Set up MCP ↗
            </a>
          </div>
        </form>
        <section aria-label="Result" aria-live="polite">
          {output && <pre>{output}</pre>}
        </section>
      </dialog>
    </>
  );
}
