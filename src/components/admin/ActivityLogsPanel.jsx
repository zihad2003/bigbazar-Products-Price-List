import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Activity, RefreshCw, AlertTriangle, AlertCircle, CheckCircle2,
  Trash2, BellRing, Search, Pause, Play, ChevronDown, ChevronRight,
} from 'lucide-react';
import { API_URL, getToken } from '../../api/client';

const LEVEL_STYLES = {
  critical: {
    badge: 'bg-red-500/15 text-red-400 border-red-500/30',
    icon: AlertTriangle,
    label: 'CRITICAL',
  },
  warn: {
    badge: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    icon: AlertCircle,
    label: 'WARN',
  },
  info: {
    badge: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    icon: CheckCircle2,
    label: 'INFO',
  },
};

function formatBdTime(ts) {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('en-GB', {
      timeZone: 'Asia/Dhaka',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  } catch {
    return String(ts);
  }
}

export default function ActivityLogsPanel({ adminTheme = 'dark', isSuperAdmin = false }) {
  const isLight = adminTheme === 'light';
  const [logs, setLogs] = useState([]);
  const [stats, setStats] = useState({ total: 0, critical: 0, warn: 0, info: 0 });
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(true);
  const [levelFilter, setLevelFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);
  const [expandedId, setExpandedId] = useState(null);
  const [testBusy, setTestBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const timerRef = useRef(null);

  const fetchLogs = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const token = await getToken();
      const params = new URLSearchParams({ limit: '150' });
      if (levelFilter !== 'all') params.set('level', levelFilter);
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      const res = await fetch(`${API_URL}/api/admin/activity-logs?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setLogs(Array.isArray(json.data) ? json.data : []);
        if (json.stats) setStats(json.stats);
        setLastUpdated(new Date());
      }
    } catch (err) {
      console.error('Failed to fetch activity logs:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [levelFilter, categoryFilter]);

  useEffect(() => {
    fetchLogs(false);
  }, [fetchLogs]);

  // Real-time 5s polling when Live mode is enabled
  useEffect(() => {
    if (!live) {
      if (timerRef.current) clearInterval(timerRef.current);
      return undefined;
    }
    timerRef.current = setInterval(() => fetchLogs(true), 5000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [live, fetchLogs]);

  const handleTestCritical = async () => {
    if (testBusy) return;
    setTestBusy(true);
    setFeedback(null);
    try {
      const token = await getToken();
      const res = await fetch(`${API_URL}/api/admin/activity-logs/test-critical`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        setFeedback({
          ok: true,
          msg: json.email_sent
            ? `Critical log recorded & alert email sent to: ${(json.recipients || []).join(', ')}`
            : `Critical log recorded. Email skipped (${json.email_reason || 'SMTP not configured'}).`,
        });
        fetchLogs(true);
      } else {
        setFeedback({ ok: false, msg: json.error || 'Test critical alert failed' });
      }
    } catch (err) {
      setFeedback({ ok: false, msg: err?.message || 'Network error' });
    } finally {
      setTestBusy(false);
    }
  };

  const handleClearLogs = async () => {
    if (!window.confirm('Clear all activity logs? This cannot be undone.')) return;
    try {
      const token = await getToken();
      const res = await fetch(`${API_URL}/api/admin/activity-logs`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setLogs([]);
        setStats({ total: 0, critical: 0, warn: 0, info: 0 });
        setFeedback({ ok: true, msg: 'Activity logs cleared.' });
      }
    } catch (err) {
      setFeedback({ ok: false, msg: err?.message || 'Failed to clear logs' });
    }
  };

  const filteredLogs = logs.filter((item) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      String(item.title || '').toLowerCase().includes(q) ||
      String(item.message || '').toLowerCase().includes(q) ||
      String(item.actor || '').toLowerCase().includes(q) ||
      String(item.category || '').toLowerCase().includes(q)
    );
  });

  const cardBg = isLight ? 'bg-white border-slate-200' : 'bg-white/[0.03] border-white/10';
  const mutedText = isLight ? 'text-slate-500' : 'text-zinc-400';
  const headingText = isLight ? 'text-slate-900' : 'text-white';

  return (
    <div className="max-w-6xl space-y-6 pb-16">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className={`text-xl font-bold tracking-tight flex items-center gap-2 ${headingText}`}>
            <Activity size={20} className="text-[#ce112d]" />
            Server <span className="text-[#ce112d]">Activity Logs</span>
          </h2>
          <p className={`text-xs mt-1 ${mutedText}`}>
            Real-time server monitoring &amp; automatic email alerts for critical situations.
            {lastUpdated && (
              <span className="ml-2 opacity-80">
                Updated {lastUpdated.toLocaleTimeString('en-GB', { hour12: true })}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setLive((v) => !v)}
            className={`h-9 px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-2 transition-colors ${
              live
                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                : isLight
                  ? 'bg-slate-100 text-slate-600 border-slate-200'
                  : 'bg-white/5 text-zinc-400 border-white/10'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${live ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-500'}`} />
            {live ? (
              <>
                <Pause size={12} /> Live (5s)
              </>
            ) : (
              <>
                <Play size={12} /> Paused
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => fetchLogs(false)}
            className={`h-9 px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors ${
              isLight
                ? 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                : 'bg-white/5 border-white/10 text-zinc-200 hover:bg-white/10'
            }`}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>

          <button
            type="button"
            disabled={testBusy}
            onClick={handleTestCritical}
            className="h-9 px-3.5 rounded-xl text-xs font-semibold bg-[#ce112d]/15 text-[#ce112d] border border-[#ce112d]/30 hover:bg-[#ce112d] hover:text-white inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <BellRing size={13} />
            {testBusy ? 'Sending…' : 'Test Critical Alert'}
          </button>

          {isSuperAdmin && (
            <button
              type="button"
              onClick={handleClearLogs}
              className="h-9 px-3 rounded-xl text-xs font-semibold bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500 hover:text-white inline-flex items-center gap-1.5 transition-colors"
              title="Clear all activity logs"
            >
              <Trash2 size={13} />
              Clear
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium ${
            feedback.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
              : 'bg-red-500/10 border-red-500/30 text-red-400'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total Events', val: stats.total, accent: headingText },
          { label: 'Critical Alerts', val: stats.critical, accent: 'text-red-400' },
          { label: 'Warnings', val: stats.warn, accent: 'text-amber-400' },
          { label: 'Normal / Info', val: stats.info, accent: 'text-emerald-400' },
        ].map((s) => (
          <div key={s.label} className={`rounded-2xl border p-4 ${cardBg}`}>
            <div className={`text-[11px] font-semibold uppercase tracking-wider ${mutedText}`}>{s.label}</div>
            <div className={`text-2xl font-black mt-1 ${s.accent}`}>{s.val}</div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className={`rounded-2xl border p-4 flex flex-wrap items-center gap-3 ${cardBg}`}>
        <div className="relative flex-1 min-w-[200px]">
          <Search size={14} className={`absolute left-3 top-1/2 -translate-y-1/2 ${mutedText}`} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search logs by title, message, actor…"
            className={`w-full h-9 pl-9 pr-3 rounded-xl text-xs border outline-none ${
              isLight
                ? 'bg-slate-50 border-slate-200 text-slate-900'
                : 'bg-black/40 border-white/10 text-white'
            }`}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {['all', 'critical', 'warn', 'info'].map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setLevelFilter(lvl)}
              className={`h-8 px-3 rounded-lg text-[11px] font-bold uppercase tracking-wider border transition-colors ${
                levelFilter === lvl
                  ? 'bg-[#ce112d] text-white border-[#ce112d]'
                  : isLight
                    ? 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    : 'bg-white/5 text-zinc-400 border-white/10 hover:bg-white/10'
              }`}
            >
              {lvl}
            </button>
          ))}
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className={`h-8 px-3 rounded-lg text-xs border outline-none ${
            isLight
              ? 'bg-slate-50 border-slate-200 text-slate-800'
              : 'bg-black/60 border-white/10 text-zinc-200'
          }`}
        >
          <option value="all">All Categories</option>
          <option value="order">Order</option>
          <option value="email">Email</option>
          <option value="auth">Auth</option>
          <option value="error">Error</option>
          <option value="courier">Courier</option>
          <option value="system">System</option>
        </select>
      </div>

      {/* Log Stream */}
      <div className={`rounded-2xl border overflow-hidden ${cardBg}`}>
        {loading && filteredLogs.length === 0 ? (
          <div className={`p-10 text-center text-xs ${mutedText}`}>Loading activity logs…</div>
        ) : filteredLogs.length === 0 ? (
          <div className={`p-10 text-center text-xs ${mutedText}`}>
            No activity logs match your filters yet.
          </div>
        ) : (
          <div className="divide-y divide-white/10">
            {filteredLogs.map((log) => {
              const style = LEVEL_STYLES[log.level] || LEVEL_STYLES.info;
              const Icon = style.icon;
              const isExpanded = expandedId === log.id;
              let parsedMeta = null;
              if (log.meta) {
                try {
                  parsedMeta = typeof log.meta === 'string' ? JSON.parse(log.meta) : log.meta;
                } catch {
                  parsedMeta = log.meta;
                }
              }

              return (
                <div key={log.id} className={`p-4 transition-colors ${isLight ? 'hover:bg-slate-50' : 'hover:bg-white/[0.02]'}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <span className={`mt-0.5 px-2 py-0.5 rounded-md border text-[10px] font-bold inline-flex items-center gap-1 shrink-0 ${style.badge}`}>
                        <Icon size={11} />
                        {style.label}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`text-xs font-semibold ${headingText}`}>{log.title}</span>
                          <span className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${isLight ? 'bg-slate-100 text-slate-600' : 'bg-white/5 text-zinc-400'}`}>
                            {log.category}
                          </span>
                          {log.actor && (
                            <span className={`text-[11px] ${mutedText}`}>by {log.actor}</span>
                          )}
                        </div>
                        {log.message && (
                          <p className={`text-xs mt-1 break-words ${mutedText}`}>{log.message}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`text-[11px] font-mono ${mutedText}`}>{formatBdTime(log.created_at)}</span>
                      {parsedMeta && (
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : log.id)}
                          className={`p-1 rounded-lg ${isLight ? 'hover:bg-slate-200 text-slate-600' : 'hover:bg-white/10 text-zinc-400'}`}
                          title="Inspect details"
                        >
                          {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && parsedMeta && (
                    <pre className={`mt-3 p-3 rounded-xl text-[11px] overflow-x-auto ${isLight ? 'bg-slate-100 text-slate-800' : 'bg-black/50 text-zinc-300 border border-white/10'}`}>
                      {typeof parsedMeta === 'string' ? parsedMeta : JSON.stringify(parsedMeta, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
