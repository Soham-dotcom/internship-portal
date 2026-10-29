import { useCallback, useEffect, useState } from 'react';

/**
 * Loads data from one API call, with loading and error state and a reload().
 * `fetcher` returns an axios promise; `data` is the response's `data.data`.
 * A response that arrives after the component unmounts or reloads is ignored.
 */
const useApiData = (fetcher, deps = []) => {
  const [state, setState] = useState({ data: null, error: '', errorCode: '', loading: true });
  const [version, setVersion] = useState(0);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableFetcher = useCallback(fetcher, deps);

  useEffect(() => {
    let active = true;
    setState((s) => ({ ...s, loading: true, error: '', errorCode: '' }));
    stableFetcher()
      .then((res) => { if (active) setState({ data: res.data.data, error: '', errorCode: '', loading: false }); })
      .catch((err) => {
        if (!active) return;
        setState({
          data: null,
          loading: false,
          error: err.response?.data?.message || err.message || 'Could not load this page.',
          errorCode: err.response?.data?.code || '',
        });
      });
    return () => { active = false; };
  }, [stableFetcher, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { ...state, reload, setData: (data) => setState((s) => ({ ...s, data })) };
};

export default useApiData;
