// Metrics describe ONE model request, not a user turn or tool execution.
export function summarizeGeneration(raw = null) {
  const number = value => value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const ttft = number(raw?.ttft);
  const streaming = number(raw?.streaming);
  const duration = ttft !== null && streaming !== null ? ttft + streaming : null;
  const output = number(raw?.output);
  const reply = number(raw?.reply);
  const thinking = number(raw?.thinking);
  const splitMatches = output !== null && reply !== null && thinking !== null && output === reply + thinking;
  return {
    requestIndex: raw?.requestIndex ?? null,
    ttft, streaming, duration, output,
    reply: splitMatches ? reply : null,
    thinking: splitMatches ? thinking : null,
    tps: output !== null && output > 0 && duration !== null && duration > 0 ? output / duration : null,
  };
}

// Footer speed is the latest COMPLETED measured request in scope.
// Verified local enums: PLANNER_RESPONSE=15, DONE=3.
function latestMeasuredSpeed(requests, steps, userStepIndex = null) {
  const childExecution = userStepIndex === null;
  const stepMap = new Map(steps.map(step => [step.idx, step]));
  let generation = null;
  let completedAtMs = 0;
  for (const request of requests) {
    if ((!childExecution && request.lastStepIndex < userStepIndex) || request.requestError?.kind !== 'none') continue;
    const response = request.stepIndices?.map(idx => stepMap.get(idx)).find(step =>
      step?.step_type === 15 && (childExecution || step.idx > userStepIndex) && step.status === 3);
    if (!response) continue;
    const candidate = summarizeGeneration(request.generation);
    if (candidate.tps === null) continue;
    generation = candidate;
    completedAtMs = (childExecution ? response.recordedCompletedAtMs || response.terminalAtMs : response.completedAtMs) || 0;
  }
  return { generation, completedAtMs };
}

const ACTIVE_STEP_STATUSES = new Set([1, 2, 8, 9, 11]);

export function summarizeTurnSpeed(requests, steps, userStepIndex) {
  if (!Number.isInteger(userStepIndex)) return null;
  return {
    userStepIndex, ...latestMeasuredSpeed(requests, steps, userStepIndex),
    hasActiveStep: steps.some(step => step.idx > userStepIndex && step.step_type !== 14 && ACTIVE_STEP_STATUSES.has(step.status)),
  };
}

export function summarizeConversationSpeed(requests = []) {
  let totalOutput = 0;
  let totalDuration = 0;
  let measuredRequests = 0;
  const tpsValues = [];
  for (const request of requests) {
    if (request?.requestError?.kind && request.requestError.kind !== 'none') continue;
    const gen = summarizeGeneration(request?.generation);
    if (gen.tps === null || !(gen.output > 0) || !(gen.duration > 0)) continue;
    totalOutput += gen.output;
    totalDuration += gen.duration;
    measuredRequests++;
    tpsValues.push(gen.tps);
  }
  let tpsStdDev = null;
  if (tpsValues.length >= 2) {
    const mean = tpsValues.reduce((sum, val) => sum + val, 0) / tpsValues.length;
    const variance = tpsValues.reduce((sum, val) => sum + (val - mean) ** 2, 0) / tpsValues.length;
    tpsStdDev = Math.sqrt(variance);
  }
  return {
    avgTps: totalDuration > 0 ? totalOutput / totalDuration : null,
    tpsStdDev,
    measuredRequests,
  };
}

export function summarizeSubagentTurnSpeed(requests, steps, execution) {
  return {
    executionId: execution.executionId, ...latestMeasuredSpeed(requests, steps),
    hasActiveStep: execution.state === 'running' || execution.state === 'queued',
  };
}

// Reported TTFTs and local step-based estimates have different timing boundaries.
const validEpoch = value => Number.isFinite(value) && value > 0 ? value : null;

export function summarizeTurnQueue(requests, steps, userStepIndex, executors = [], childExecution = false) {
  if (!Number.isInteger(userStepIndex)) return null;
  // An older request can create its response step after the next input.
  const priorPlannerLinks = new Set();
  const currentPlannerLinks = new Set();
  for (const request of childExecution ? [] : requests) {
    const input = request.lastStepIndex;
    if (!Number.isInteger(input) || input < 0) continue;
    const links = input < userStepIndex ? priorPlannerLinks : currentPlannerLinks;
    for (const idx of request.stepIndices || []) {
      if (idx > userStepIndex) links.add(idx);
    }
  }
  const isPriorLink = idx => priorPlannerLinks.has(idx) && !currentPlannerLinks.has(idx);
  const isPriorPlanner = step => step.step_type === 15 && isPriorLink(step.idx);
  const scope = steps.filter(step => step.idx >= userStepIndex && !isPriorPlanner(step));
  const user = scope.find(step => step.idx === userStepIndex && step.step_type === 14);
  if (!user && !childExecution) return null;

  const active = scope.some(step => step.step_type !== 14 && ACTIVE_STEP_STATUSES.has(step.status));
  const executor = executors.filter(item => item.lastStepIndex >= userStepIndex).at(-1);
  const finalStep = executor && scope.find(step => step.idx === executor.lastStepIndex);
  const laterExecution = executor && scope.some(step => step.idx > executor.lastStepIndex && ![14, 101, 17].includes(step.step_type));
  const executionMatches = finalStep && (!executor.executionId || !finalStep.executionId || executor.executionId === finalStep.executionId);
  const executorEnded = Boolean(executor && executionMatches && !laterExecution && ![0, 7, 12].includes(executor.reason));
  const turnTerminal = childExecution ? executorEnded : !active && (
    executorEnded || ([6, 12].includes(user?.status) && scope.every(step => step.step_type === 14))
  );

  const plannerIndices = new Set(scope.filter(step => step.step_type === 15).map(step => step.idx));
  const coveredSteps = new Set();
  const waits = [];
  for (const request of requests) {
    const input = request.lastStepIndex;
    const links = request.stepIndices || [];
    // Child requests have already been scoped by execution, not by input.
    if (!childExecution) {
      if (Number.isInteger(input) && input >= 0) {
        if (input < userStepIndex) continue;
      } else if (!links.some(idx => plannerIndices.has(idx)) ||
          links.some(idx => idx <= userStepIndex || isPriorLink(idx))) {
        // A generated step can identify the wait when the request has no input index.
        continue;
      }
    }
    const ttft = request.generation?.ttft;
    if (ttft !== null && ttft !== undefined && Number.isFinite(ttft) && ttft >= 0) {
      waits.push(ttft);
      for (const idx of links) coveredSteps.add(idx);
    }
  }
  for (const step of scope) {
    if (step.step_type !== 15 || coveredSteps.has(step.idx)) continue;
    const created = validEpoch(step.createdAtMs);
    const generating = validEpoch(step.generatingAtMs);
    if (created && generating && generating >= created) {
      waits.push((generating - created) / 1000);
    }
  }

  const hasActiveTool = scope.some(step => step.step_type !== 14 && step.step_type !== 15 && ACTIVE_STEP_STATUSES.has(step.status));
  const hasStreamingPlanner = scope.some(step => step.step_type === 15 && step.status === 8);
  // An older planner is not counted here, but may still be keeping the composer in Working.
  const hasPriorActivePlanner = steps.some(step => isPriorPlanner(step) && ACTIVE_STEP_STATUSES.has(step.status));
  const pendingPlanner = scope.findLast(step => step.step_type === 15 && [1, 2].includes(step.status));
  // Status and timing records can arrive in different snapshots.
  const waitingPendingPlanner = Boolean(pendingPlanner && !coveredSteps.has(pendingPlanner.idx) && !validEpoch(pendingPlanner.generatingAtMs));
  let waitingSinceMs = null;
  if (!turnTerminal && !hasActiveTool && !hasStreamingPlanner) {
    if (pendingPlanner) {
      if (waitingPendingPlanner) {
        waitingSinceMs = validEpoch(pendingPlanner.createdAtMs);
      }
    } else if (!childExecution && !hasPriorActivePlanner) {
      const relevant = scope.filter(step => !(step.step_type === 14 && step.status === 11) && ![101, 17].includes(step.step_type));
      const last = relevant.at(-1);
      if (last) {
        if (last.step_type === 14) {
          waitingSinceMs = validEpoch(last.inputStartedAtMs);
        } else if (last.step_type !== 15 || last.status === 3) {
          waitingSinceMs = validEpoch(last.recordedCompletedAtMs) || validEpoch(last.terminalAtMs);
        }
      }
    }
  }

  return {
    userStepIndex,
    waits,
    waitingSinceMs,
    hasPendingPlanner: waitingPendingPlanner,
    hasStreamingPlanner,
    hasActiveTool,
    turnTerminal,
  };
}

const MAX_CONTEXT_HISTORY_POINTS = 36;

export function summarizeContextHistory(turns = [], checkpoints = []) {
  const cpIndices = (Array.isArray(checkpoints) ? checkpoints : [])
    .map(cp => (typeof cp === 'number' ? cp : Number(cp?.idx)))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const validTurns = Array.isArray(turns) ? turns.filter(t => Number(t?.contextTokens) > 0) : [];
  if (validTurns.length === 0) {
    return {
      compactions: cpIndices.length,
      confirmedCompactions: cpIndices.length,
      inferredCompactions: 0,
      pendingCheckpoints: cpIndices.length,
      peakTokens: 0,
      points: [],
      cycles: [],
    };
  }

  // Filter out stale late-arriving requests whose step position regresses behind already observed turns.
  const orderedTurns = [];
  let maxKnownStep = -1;
  for (const t of validTurns) {
    const stepPos = Number.isInteger(t?.lastStepIndex) && t.lastStepIndex >= 0 ? t.lastStepIndex : null;
    if (stepPos !== null) {
      if (stepPos < maxKnownStep) continue;
      maxKnownStep = stepPos;
    }
    orderedTurns.push({ turn: t, stepPos, hasKnownOrder: stepPos !== null });
  }

  const confirmedSet = new Set();
  const boundaryCpCount = new Map();
  const inferredSet = new Set();
  let confirmedCompactions = 0;
  let leadingCheckpoints = 0;
  let pendingCheckpoints = 0;
  for (const cpIdx of cpIndices) {
    const postIdx = orderedTurns.findIndex(item => item.stepPos !== null && item.stepPos >= cpIdx);
    const hasKnownBefore = postIdx > 0 && orderedTurns.slice(0, postIdx).some(item => item.hasKnownOrder && item.stepPos < cpIdx);
    if (hasKnownBefore) {
      confirmedCompactions++;
      confirmedSet.add(postIdx);
      boundaryCpCount.set(postIdx, (boundaryCpCount.get(postIdx) || 0) + 1);
    } else if (postIdx >= 0) {
      // Checkpoint has no known-order prior sample before it: count it, without drawing an unanchored chart drop.
      confirmedCompactions++;
      leadingCheckpoints++;
    } else {
      confirmedCompactions++;
      pendingCheckpoints++;
    }
  }
  for (let i = 1; i < orderedTurns.length; i++) {
    if (confirmedSet.has(i)) continue;
    const prev = orderedTurns[i - 1];
    const curr = orderedTurns[i];
    // Infer compaction from sharp drops only between consecutively ordered comparable samples.
    if (prev.hasKnownOrder && curr.hasKnownOrder && curr.turn.contextTokens < prev.turn.contextTokens * 0.7) {
      inferredSet.add(i);
    }
  }

  const orderedBoundaries = [...new Set([...confirmedSet, ...inferredSet])].sort((a, b) => a - b);
  const totalCompactions = confirmedCompactions + inferredSet.size;
  let peakTokens = 0;
  for (const item of orderedTurns) {
    if (item.turn.contextTokens > peakTokens) peakTokens = item.turn.contextTokens;
  }

  const cycles = [];
  let seqCursor = leadingCheckpoints;
  for (let c = 0; c < orderedBoundaries.length; c++) {
    const startIdx = c === 0 ? 0 : orderedBoundaries[c - 1];
    const boundaryIdx = orderedBoundaries[c];
    let cyclePeak = 0;
    for (let i = startIdx; i < boundaryIdx; i++) {
      if (orderedTurns[i].hasKnownOrder && orderedTurns[i].turn.contextTokens > cyclePeak) {
        cyclePeak = orderedTurns[i].turn.contextTokens;
      }
    }
    const isConfirmed = confirmedSet.has(boundaryIdx);
    const eventCount = isConfirmed ? (boundaryCpCount.get(boundaryIdx) || 1) : 1;
    const seq = seqCursor + 1;
    const seqEnd = seqCursor + eventCount;
    seqCursor = seqEnd;
    cycles.push({
      from: cyclePeak,
      to: orderedTurns[boundaryIdx].turn.contextTokens,
      source: isConfirmed ? 'confirmed' : 'inferred',
      seq,
      seqEnd,
    });
  }

  const fullPoints = orderedTurns.map((item, idx) => {
    const compactionSource = confirmedSet.has(idx) ? 'confirmed' : inferredSet.has(idx) ? 'inferred' : null;
    return {
      step: idx + 1,
      used: item.turn.contextTokens,
      compacted: compactionSource !== null,
      compactionSource,
    };
  });

  if (fullPoints.length <= MAX_CONTEXT_HISTORY_POINTS) {
    return {
      compactions: totalCompactions,
      confirmedCompactions,
      inferredCompactions: inferredSet.size,
      pendingCheckpoints,
      peakTokens,
      points: fullPoints,
      cycles: cycles.slice(-4),
    };
  }

  let peakIdx = 0;
  for (let i = 0; i < fullPoints.length; i++) {
    if (fullPoints[i].used > fullPoints[peakIdx].used) peakIdx = i;
  }
  const selected = new Set([0, fullPoints.length - 1, peakIdx]);
  // If the peak itself sits on a compaction boundary, also reserve its predecessor so the pair stays intact.
  if ((confirmedSet.has(peakIdx) || inferredSet.has(peakIdx)) && peakIdx > 0 && selected.size < MAX_CONTEXT_HISTORY_POINTS) {
    selected.add(peakIdx - 1);
  }
  let allCompactionsPaired = true;
  // Keep recent compaction pairs [before, after] intact from newest to oldest.
  for (let c = orderedBoundaries.length - 1; c >= 0; c--) {
    const idx = orderedBoundaries[c];
    const pair = idx > 0 ? [idx - 1, idx] : [idx];
    const needed = pair.filter(p => !selected.has(p));
    if (selected.size + needed.length > MAX_CONTEXT_HISTORY_POINTS) {
      allCompactionsPaired = false;
      break;
    }
    for (const p of needed) selected.add(p);
  }

  if (allCompactionsPaired) {
    const remaining = MAX_CONTEXT_HISTORY_POINTS - selected.size;
    if (remaining > 0) {
      const step = (fullPoints.length - 1) / (remaining + 1);
      for (let k = 1; k <= remaining; k++) {
        selected.add(Math.round(k * step));
      }
    }
  }

  const sortedSelected = [...selected].sort((a, b) => a - b);
  const selectedSet = new Set(sortedSelected);
  const points = sortedSelected.map(idx => {
    const pt = fullPoints[idx];
    if (pt.compacted && idx > 0 && !selectedSet.has(idx - 1)) {
      return { ...pt, compacted: false, compactionSource: null };
    }
    return pt;
  });

  return {
    compactions: totalCompactions,
    confirmedCompactions,
    inferredCompactions: inferredSet.size,
    pendingCheckpoints,
    peakTokens,
    points,
    cycles: cycles.slice(-4),
  };
}
