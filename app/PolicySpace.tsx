"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";

type PolicyNodeId = "move" | "make" | "measure";

type PolicyNode = {
  id: PolicyNodeId;
  index: string;
  label: string;
  shortLabel: string;
  evidence: string;
  description: string;
  position: {
    x: string;
    y: string;
    z: string;
  };
};

type SpaceStyle = CSSProperties & Record<`--${string}`, string | number>;

const POLICY_NODES: PolicyNode[] = [
  {
    id: "move",
    index: "01",
    label: "Help families move",
    shortLabel: "Move",
    evidence: "Published RCT benchmark",
    description:
      "Support access to higher-opportunity neighborhoods while keeping transportability assumptions visible.",
    position: { x: "19%", y: "72%", z: "42px" },
  },
  {
    id: "make",
    index: "02",
    label: "Create opportunity in place",
    shortLabel: "Make",
    evidence: "Modeled capacity",
    description:
      "Seed neighborhood investment without inventing a local treatment effect from descriptive data.",
    position: { x: "55%", y: "49%", z: "108px" },
  },
  {
    id: "measure",
    index: "03",
    label: "Build credible evaluation",
    shortLabel: "Measure",
    evidence: "Identification first",
    description:
      "Fund the design, uncertainty analysis, and privacy controls needed to learn what actually works.",
    position: { x: "81%", y: "24%", z: "168px" },
  },
];

const PARTICLES = Array.from({ length: 28 }, (_, index) => ({
  x: 8 + ((index * 37) % 86),
  y: 9 + ((index * 29) % 78),
  z: -90 + ((index * 47) % 230),
  size: 2 + (index % 4),
  delay: -0.18 * (index % 9),
}));

export function PolicySpace() {
  const sceneRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<number | null>(null);
  const [activeNode, setActiveNode] = useState<PolicyNodeId>("measure");

  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
      }
    },
    [],
  );

  const selected =
    POLICY_NODES.find((node) => node.id === activeNode) ?? POLICY_NODES[2];

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const scene = sceneRef.current;
    if (!scene || event.pointerType === "touch") return;

    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;

    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
    }
    frameRef.current = requestAnimationFrame(() => {
      scene.style.setProperty("--tilt-x", `${(-y * 8).toFixed(2)}deg`);
      scene.style.setProperty("--tilt-y", `${(x * 10).toFixed(2)}deg`);
      scene.style.setProperty("--light-x", `${((x + 0.5) * 100).toFixed(1)}%`);
      scene.style.setProperty("--light-y", `${((y + 0.5) * 100).toFixed(1)}%`);
    });
  }

  function resetPointer() {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.style.setProperty("--tilt-x", "0deg");
    scene.style.setProperty("--tilt-y", "0deg");
    scene.style.setProperty("--light-x", "72%");
    scene.style.setProperty("--light-y", "20%");
  }

  return (
    <div className="policy-space">
      <div className="space-topline">
        <span>Conceptual policy space / 01</span>
        <strong>
          <i aria-hidden="true" />
          Interactive model
        </strong>
      </div>

      <div
        className="space-viewport"
        onPointerMove={handlePointerMove}
        onPointerLeave={resetPointer}
      >
        <div className="space-scene" ref={sceneRef}>
          <div className="space-light" aria-hidden="true" />
          <div className="space-grid space-grid-back" aria-hidden="true" />
          <div className="space-grid space-grid-floor" aria-hidden="true" />

          <svg
            className="frontier-trace"
            viewBox="0 0 800 560"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="frontierGlow" x1="0" y1="1" x2="1" y2="0">
                <stop offset="0" stopColor="#f05a47" />
                <stop offset="0.55" stopColor="#d8f239" />
                <stop offset="1" stopColor="#62ddd5" />
              </linearGradient>
              <filter id="softGlow" x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>
            <path
              className="frontier-shadow"
              d="M 105 472 C 108 310, 222 214, 357 162 S 612 112, 704 88"
            />
            <path
              className="frontier-line"
              d="M 105 472 C 108 310, 222 214, 357 162 S 612 112, 704 88"
              pathLength="1"
            />
          </svg>

          <div className="particle-field" aria-hidden="true">
            {PARTICLES.map((particle, index) => (
              <i
                key={index}
                style={
                  {
                    "--particle-x": `${particle.x}%`,
                    "--particle-y": `${particle.y}%`,
                    "--particle-z": `${particle.z}px`,
                    "--particle-size": `${particle.size}px`,
                    "--particle-delay": `${particle.delay}s`,
                  } as SpaceStyle
                }
              />
            ))}
          </div>

          {POLICY_NODES.map((node) => (
            <button
              type="button"
              className={`policy-node policy-node-${node.id}${
                activeNode === node.id ? " active" : ""
              }`}
              aria-pressed={activeNode === node.id}
              aria-label={`${node.label}: ${node.evidence}`}
              key={node.id}
              onClick={() => setActiveNode(node.id)}
              onFocus={() => setActiveNode(node.id)}
              onPointerEnter={() => setActiveNode(node.id)}
              style={
                {
                  "--node-x": node.position.x,
                  "--node-y": node.position.y,
                  "--node-z": node.position.z,
                } as SpaceStyle
              }
            >
              <span className="node-orbit orbit-one" aria-hidden="true" />
              <span className="node-orbit orbit-two" aria-hidden="true" />
              <span className="node-core">
                <small>{node.index}</small>
                <strong>{node.shortLabel}</strong>
              </span>
              <span className="node-label">{node.label}</span>
            </button>
          ))}
        </div>

        <div className="space-hud" aria-live="polite">
          <span>Selected policy vector</span>
          <strong>{selected.label}</strong>
          <p>{selected.description}</p>
          <small>{selected.evidence}</small>
        </div>

        <p className="space-axis space-axis-y">confidence-adjusted reach</p>
        <p className="space-axis space-axis-x">policy commitment</p>

        <div className="space-legend">
          <span>Move pointer to explore · select a node</span>
          <strong>Illustrative only · not estimated data</strong>
        </div>
      </div>

      <div className="visual-caption">
        <span>Move · Make · Measure</span>
        <p>
          The optimum is a research question,
          <br />
          not a dashboard default.
        </p>
      </div>
    </div>
  );
}
