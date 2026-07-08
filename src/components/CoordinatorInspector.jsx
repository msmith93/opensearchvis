import { useEffect, useMemo, useState } from 'react'
import { motion, AnimatePresence, LayoutGroup } from 'framer-motion'
import { rectCenter, selectorRect } from './tokenFlight'
import { GATHER_STEPS, computeGather } from '../ops/search'
import { INSPECTOR_DWELL_MS } from '../timing'
import Stepper from './Stepper'

// Step indices into GATHER_STEPS: receive(0) merge(1) topk(2) fetch(3) ready(4).

// A zoom-in overlay for the coordinator during the gather/fetch phases of a
// search. A mini-stepper walks the coordinator's side of two-phase search:
// per-shard hit lists arrive (ids + scores only), merge into one global
// ranking, the top-k survive while the rest are evicted, and only the winners'
// full _source is fetched from their home shards. All motion is framer layout
// reflow — every doc chip carries a layoutId, so chips glide from their shard
// column into the ranked lane and evicted chips peel off.
export default function CoordinatorInspector({ open, search, docs, query, onClose }) {
  const show = open && !!search

  let initial = { opacity: 0, scale: 0.25 }
  if (show) {
    const c = rectCenter(selectorRect('[data-coordinator]'))
    if (c)
      initial = {
        opacity: 0,
        scale: 0.25,
        x: c.x - window.innerWidth / 2,
        y: c.y - window.innerHeight / 2,
      }
  }

  return (
    <AnimatePresence>
      {show && (
        <motion.div
          className="shard-inspector-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          onClick={onClose}
        >
          <motion.div
            className="shard-inspector coord"
            initial={initial}
            animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
            exit={initial}
            transition={{ type: 'spring', stiffness: 260, damping: 26 }}
            onClick={(e) => e.stopPropagation()}
          >
            <InspectorBody search={search} docs={docs} query={query} onClose={onClose} />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function InspectorBody({ search, docs, query, onClose }) {
  const gather = useMemo(() => computeGather(search), [search])
  const terms = search.terms

  const last = GATHER_STEPS.length - 1
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(true)

  // Auto-play clock.
  useEffect(() => {
    if (!playing) return
    if (step >= last) {
      setPlaying(false)
      return
    }
    const id = setTimeout(() => setStep((s) => Math.min(last, s + 1)), INSPECTOR_DWELL_MS)
    return () => clearTimeout(id)
  }, [playing, step, last])

  const go = (delta) => {
    setPlaying(false)
    setStep((s) => Math.max(0, Math.min(last, s + delta)))
  }

  const current = GATHER_STEPS[step]

  return (
    <>
      <div className="si-head">
        <div className="si-title">
          <span className="badge-coord">coordinator</span> node-1
          <span className="si-sub"> — gather + fetch</span>
        </div>
        <button className="si-close" onClick={onClose} title="Close">
          ✕
        </button>
      </div>

      <div className="si-explain">
        <h4>{current.title}</h4>
        <p>{current.blurb}</p>
      </div>

      {/* Persistent query line — the query was analyzed back at op step 0, so the
          term chips are shown immediately (no scan). */}
      <div className="si-querybox">
        <div className="si-query-box">
          <span className="si-query-label">query</span>
          <span className="si-query-str">“{query}”</span>
          <span className="si-arrow">→</span>
          {terms.length ? (
            terms.map((t) => (
              <span key={t} className="term-chip">
                {t}
              </span>
            ))
          ) : (
            <em className="empty-note">no terms</em>
          )}
        </div>
      </div>

      <div className="si-scroll">
        <GatherStage step={step} gather={gather} docs={docs} />
      </div>

      <div className="si-stepper">
        <Stepper
          steps={GATHER_STEPS}
          step={step}
          opLabel="coordinator · gather + fetch"
          playing={playing}
          onPrev={() => go(-1)}
          onNext={() => go(1)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
      </div>
    </>
  )
}

// The stage: per-shard incoming columns (step 0), then one ranked lane the
// chips reflow into (steps 1+). Chips share layoutId `co-${docId}` — doc ids
// are unique across shards (routing puts each doc on exactly one shard), and
// the `co-` prefix keeps them clear of the shard inspector's `res-` namespace.
function GatherStage({ step, gather, docs }) {
  const laneItems =
    step >= 2 ? gather.winners : step === 1 ? gather.merged : []
  const evicted = step >= 2 ? gather.evicted : []
  const noHits = gather.merged.length === 0

  const titles = [
    'Incoming: ids + scores from each shard',
    'Merged + ranked globally',
    `Top-k winners (k = ${gather.k})`,
    'Fetch: full _source for the winners only',
    'Response — ranked, hydrated results',
  ]

  return (
    <LayoutGroup>
      <div className="si-block">
        <p className="section-title">{titles[step]}</p>

        {/* step 0: one column per shard, each with its local hit list */}
        {step === 0 && (
          <div className="ci-cols">
            {gather.shards.map(({ sid, sv, hits }) => (
              <div key={sid} className="ci-col">
                <div className="ci-col-head">
                  shard {sid} · <span className={'role-badge ' + sv.role}>{sv.role}</span>{' '}
                  on {sv.node}
                </div>
                {hits.length === 0 ? (
                  <div className="ss-none">no local hits</div>
                ) : (
                  hits.map((h, i) => (
                    <Chip key={h.docId} h={h} docs={docs} delay={i * 0.05} />
                  ))
                )}
              </div>
            ))}
          </div>
        )}

        {/* steps 1+: the single ranked lane */}
        {step >= 1 && (
          <div className="si-lane-chips">
            <AnimatePresence>
              {noHits ? (
                <div className="ss-none">no matching docs</div>
              ) : (
                laneItems.map((h, i) => (
                  <motion.div
                    key={h.docId}
                    layout
                    layoutId={`co-${h.docId}`}
                    className="si-lane-item"
                    initial={{ opacity: 0, scale: 0.7 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.7 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                  >
                    <span className="si-rank">#{i + 1}</span>
                    <DocChip id={h.docId} docs={docs} />
                    <span className="score">score {h.score}</span>
                    <span className="ci-from">from shard {h.shard}</span>
                    {step >= 3 && (
                      <motion.span
                        className="ci-doc-title"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ delay: 0.15 + i * 0.1 }}
                      >
                        “{docs[h.docId]?.title}”
                        <span className="ci-source-note"> ← _source from shard {h.shard}</span>
                      </motion.span>
                    )}
                  </motion.div>
                ))
              )}
            </AnimatePresence>
          </div>
        )}

        {/* step 2+: evicted chips peel off below the lane */}
        {step >= 2 &&
          !noHits &&
          (evicted.length > 0 ? (
            <div className="si-evicted">
              evicted:
              <AnimatePresence>
                {evicted.map((h) => (
                  <motion.span
                    key={h.docId}
                    layout
                    layoutId={`co-${h.docId}`}
                    className="si-evicted-chip"
                    exit={{ opacity: 0, scale: 0.6 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                  >
                    <DocChip id={h.docId} docs={docs} />
                    <span className="score">{h.score}</span>
                  </motion.span>
                ))}
              </AnimatePresence>
            </div>
          ) : (
            step === 2 && (
              <div className="si-return-note">
                all {gather.merged.length} hit{gather.merged.length === 1 ? '' : 's'} fit
                within k — nothing to evict
              </div>
            )
          ))}

        {step >= 4 && !noHits && (
          <div className="si-return-note">↩ ready to return to the client</div>
        )}
      </div>
    </LayoutGroup>
  )
}

function Chip({ h, docs, delay = 0 }) {
  return (
    <motion.div
      layout
      layoutId={`co-${h.docId}`}
      className="si-lane-item"
      initial={{ opacity: 0, scale: 0.7 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ delay, type: 'spring', stiffness: 360, damping: 28 }}
    >
      <DocChip id={h.docId} docs={docs} />
      <span className="score">{h.score}</span>
    </motion.div>
  )
}

function DocChip({ id, docs }) {
  const d = docs[id]
  return (
    <span className="doc-chip" style={{ background: d?.color || '#888' }}>
      {id}
    </span>
  )
}
