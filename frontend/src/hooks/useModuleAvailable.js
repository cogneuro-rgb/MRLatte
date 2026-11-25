import { useState, useEffect } from "react";

/**
 * Checks whether a backend module is available by calling `checkFn` once on
 * mount. Returns null while loading, true if available, or the raw response
 * object if the module responded but `ok` was falsy (used to show error details).
 *
 * @param {() => Promise<{ ok: boolean } | false>} checkFn
 * @returns {null | true | object | false}
 */
export function useModuleAvailable(checkFn) {
  const [available, setAvailable] = useState(null);
  useEffect(() => {
    let live = true;
    // A check that rejects counts as unavailable — otherwise the panel stayed
    // on "loading" for good.
    Promise.resolve()
      .then(checkFn)
      .then((info) => { if (live) setAvailable(info?.ok ? true : (info || false)); })
      .catch(() => { if (live) setAvailable(false); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return available;
}
