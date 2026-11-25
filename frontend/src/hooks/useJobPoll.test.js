import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { useJobPoll } from "./useJobPoll";

jest.mock("@/lib/notify", () => ({ notifyIfAway: jest.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// A job outlives renders: when it finishes, the panel's CURRENT onDone must
// run (it reads current state), and a slow status call must not let a second
// tick start alongside it and finish the job twice.
describe("useJobPoll", () => {
  let root;
  let api;
  function Probe(props) {
    api = useJobPoll(props);
    return null;
  }
  const render = (props) => act(async () => { root.render(<Probe {...props} />); });

  beforeEach(() => {
    jest.useFakeTimers();
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => {
    act(() => root.unmount());
    jest.useRealTimers();
  });

  test("one status call at a time, and onDone runs once, from the latest render", async () => {
    let resolveStatus;
    const statusFn = jest.fn(() => new Promise((r) => { resolveStatus = r; }));
    const firstOnDone = jest.fn();
    const latestOnDone = jest.fn();

    await render({ statusFn, cancelFn: jest.fn(), onDone: firstOnDone });
    await act(async () => { api.setJob({ jobId: "j1" }); });
    expect(statusFn).toHaveBeenCalledTimes(1);

    // Several intervals pass while the first call is still pending.
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(statusFn).toHaveBeenCalledTimes(1);

    // The panel re-renders with a new onDone before the job finishes.
    await render({ statusFn, cancelFn: jest.fn(), onDone: latestOnDone });
    await act(async () => { resolveStatus({ done: true, stage: "done" }); });
    await act(async () => { jest.advanceTimersByTime(5000); });

    expect(firstOnDone).not.toHaveBeenCalled();
    expect(latestOnDone).toHaveBeenCalledTimes(1);
    expect(api.job).toBeNull();
  });
});
