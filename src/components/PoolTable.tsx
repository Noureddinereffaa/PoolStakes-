import React, { useRef, useEffect, useState, MouseEvent } from 'react';
import { Ball, RoomState } from '../types';
import { RotateCcw, ShieldCheck, Zap, Crosshair, Sliders } from 'lucide-react';
import { poolAudio } from '../utils/audio';

interface PoolTableProps {
  roomState: RoomState;
  onShoot: (angle: number, power: number, spinX: number, spinY: number) => void;
  onResetCueBall: (x: number, y: number) => void;
  myPlayerId: string;
  isMyTurn: boolean;
  physicsFrames: Array<Array<{ id: number; x: number; y: number; isPocketed: boolean }>> | null;
  onClearFrames: () => void;
}

export default function PoolTable({
  roomState,
  onShoot,
  onResetCueBall,
  myPlayerId,
  isMyTurn,
  physicsFrames,
  onClearFrames,
}: PoolTableProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Interaction States
  const [aimAngle, setAimAngle] = useState(0); // angle in radians
  const [shotPower, setShotPower] = useState(40); // 1 - 100
  const [spinX, setSpinX] = useState(0); // Left/Right spin (English) from -1.0 to 1.0 (الدوران الجانبي)
  const [spinY, setSpinY] = useState(0); // Backspin/Topspin (Draw/Follow) from -1.0 to 1.0 (الدوران العمودي أو ضربات السحب والدفع)
  const [isScratchPlacing, setIsScratchPlacing] = useState(false);
  const [placedPos, setPlacedPos] = useState({ x: 200, y: 200 });
  const [isAimingWithMouse, setIsAimingWithMouse] = useState(false);

  // Difficulty / Guidelines style control: 'easy' (Full laser) | 'medium' (Semi-realistic) | 'hard' (Pro / Realistic)
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('hard');

  // Premium 3D & Sensory Polish Refs
  const ballRotationsRef = useRef<Record<number, { ux?: number[]; uy?: number[]; uz?: number[]; angle: number; pitch: number; yaw: number }>>({});
  const impactShakeRef = useRef<number>(0);
  const feltRipplesRef = useRef<Array<{ x: number; y: number; radius: number; maxRadius: number; opacity: number; color: string }>>([]);
  const chalkParticlesRef = useRef<Array<{ x: number; y: number; vx: number; vy: number; size: number; opacity: number; color: string }>>([]);
  const dustSpecksRef = useRef<Array<{ x: number; y: number; vx: number; vy: number; radius: number; alpha: number; speed: number }>>([]);
  const sinkingBallsRef = useRef<Array<{ id: number; ball: Ball; progress: number; maxProgress: number; pocketX: number; pocketY: number }>>([]);

  // Playback Animation States
  const [animatedBalls, setAnimatedBalls] = useState<Ball[]>(roomState.balls);
  const [isAnimating, setIsAnimating] = useState(false);

  // Decorator/Animator separation to prevent shot replays
  const [isPulling, setIsPulling] = useState(false);
  const [waitingForSync, setWaitingForSync] = useState(false);
  const lastBallsRef = useRef<string>(JSON.stringify(roomState.balls));
  const pullStartPosRef = useRef<{ x: number; y: number } | null>(null);

  // Sync static balls when NOT animating AND NOT waiting for next state sync from server
  useEffect(() => {
    if (!isAnimating && !waitingForSync) {
      setAnimatedBalls(roomState.balls);
      lastBallsRef.current = JSON.stringify(roomState.balls);
    }
  }, [roomState.balls, isAnimating, waitingForSync]);

  // Watch for incoming state sync from server to clear the waiting flag
  useEffect(() => {
    if (waitingForSync && !isAnimating) {
      const currentHash = JSON.stringify(roomState.balls);
      if (currentHash !== lastBallsRef.current) {
        setWaitingForSync(false);
        setAnimatedBalls(roomState.balls);
        lastBallsRef.current = currentHash;
      }
    }
  }, [roomState.balls, isAnimating, waitingForSync]);

  // Keyboard controls for high-precision aiming & professional power tuning
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isMyTurn || isAnimating || isScratchPlacing) return;

      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return; // ignore typing input

      switch (e.key) {
        case 'ArrowLeft':
        case 'a':
        case 'A':
          e.preventDefault();
          setAimAngle((prev) => {
            let n = prev - 0.015;
            while (n > Math.PI) n -= Math.PI * 2;
            while (n < -Math.PI) n += Math.PI * 2;
            return n;
          });
          break;
        case 'ArrowRight':
        case 'd':
        case 'D':
          e.preventDefault();
          setAimAngle((prev) => {
            let n = prev + 0.015;
            while (n > Math.PI) n -= Math.PI * 2;
            while (n < -Math.PI) n += Math.PI * 2;
            return n;
          });
          break;
        case 'ArrowUp':
        case 'w':
        case 'W':
          e.preventDefault();
          setShotPower((prev) => Math.min(100, prev + 2));
          break;
        case 'ArrowDown':
        case 's':
        case 'S':
          e.preventDefault();
          setShotPower((prev) => Math.max(5, prev - 2));
          break;
        case '1':
          setShotPower(25);
          break;
        case '2':
          setShotPower(50);
          break;
        case '3':
          setShotPower(75);
          break;
        case '4':
          setShotPower(100);
          break;
        case ' ':
        case 'Enter':
          e.preventDefault();
          handleShootClick();
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMyTurn, isAnimating, isScratchPlacing, aimAngle, shotPower, spinX, spinY, animatedBalls]);

  // Handle physics animation separate from static sync to prevent double triggering/replays
  useEffect(() => {
    if (physicsFrames && physicsFrames.length > 0) {
      setIsAnimating(true);
      setWaitingForSync(true);
      let currentFrameIdx = 0;
      let lastCheckedIntegerIdx = -1;
      const initialBallsCopy = [...roomState.balls];
      
      // Dynamic pacing: Powerful or long shots play up to 1.65x speed to keep action exciting, while regular shots run at 1.38x.
      const basePlayMultiplier = physicsFrames.length > 350 ? 1.65 : 1.38;

      const interval = setInterval(() => {
        if (currentFrameIdx < physicsFrames.length) {
          const indexFloor = Math.floor(currentFrameIdx);
          const indexCeil = Math.min(physicsFrames.length - 1, Math.ceil(currentFrameIdx));
          const ratio = currentFrameIdx - indexFloor;

          const frameFloor = physicsFrames[indexFloor];
          const frameCeil = physicsFrames[indexCeil];

          // Sound triggers and collisions (checking integer frame indices as they are crossed)
          if (indexFloor > lastCheckedIntegerIdx) {
            for (let stepIdx = lastCheckedIntegerIdx + 1; stepIdx <= indexFloor; stepIdx++) {
              if (stepIdx === 0) continue;
              const frame = physicsFrames[stepIdx];
              const prevFrame = physicsFrames[stepIdx - 1];
              if (!frame || !prevFrame) continue;

              // Pocket score ripples & triggers
              frame.forEach((bf) => {
                const prevBf = prevFrame.find((b) => b.id === bf.id);
                if (bf.isPocketed && prevBf && !prevBf.isPocketed) {
                  poolAudio.playPocketIn();

                  // Find closest pocket center to lock the vortex attraction
                  const pCenters = [
                    { x: 22, y: 22 }, { x: 400, y: 18 }, { x: 778, y: 22 },
                    { x: 22, y: 378 }, { x: 400, y: 382 }, { x: 778, y: 378 }
                  ];
                  let closestP = pCenters[0];
                  let minDist = Infinity;
                  pCenters.forEach((p) => {
                    const dist = Math.hypot(bf.x - p.x, bf.y - p.y);
                    if (dist < minDist) {
                      minDist = dist;
                      closestP = p;
                    }
                  });

                  // Find original full ball structure
                  const origBall = initialBallsCopy.find(b => b.id === bf.id);

                  // Add to high-fidelity sinking simulation
                  sinkingBallsRef.current.push({
                    id: bf.id,
                    ball: origBall ? { ...origBall, x: bf.x, y: bf.y } : { ...bf, color: '#34d399', type: 'solid', radius: 10 } as any,
                    progress: 0,
                    maxProgress: 40, // 40 animation frames inside requestAnimationFrame
                    pocketX: closestP.x,
                    pocketY: closestP.y
                  });

                  feltRipplesRef.current.push({
                    x: bf.x,
                    y: bf.y,
                    radius: 5,
                    maxRadius: 36,
                    opacity: 0.9,
                    color: 'rgba(52, 211, 153, 0.6)'
                  });

                  // Generates extremely realistic splash sparks color-coded to the ball's actual color!
                  const ballColor = origBall?.color || '#34d399';
                  for (let k = 0; k < 15; k++) {
                    chalkParticlesRef.current.push({
                      x: bf.x,
                      y: bf.y,
                      vx: (Math.random() - 0.5) * 4.5 + (closestP.x - bf.x) * 0.1,
                      vy: (Math.random() - 0.5) * 4.5 + (closestP.y - bf.y) * 0.1,
                      size: Math.random() * 2.8 + 0.8,
                      opacity: 0.90,
                      color: ballColor
                    });
                  }
                }
              });

              // Ball collision audio & sparkles
              for (let i = 0; i < frame.length; i++) {
                const b1 = frame[i];
                if (b1.isPocketed) continue;
                for (let j = i + 1; j < frame.length; j++) {
                  const b2 = frame[j];
                  if (b2.isPocketed) continue;

                  const dx = b1.x - b2.x;
                  const dy = b1.y - b2.y;
                  const distSq = dx * dx + dy * dy;
                  if (distSq <= 405) {
                    const prevB1 = prevFrame.find((b) => b.id === b1.id);
                    const prevB2 = prevFrame.find((b) => b.id === b2.id);
                    if (prevB1 && prevB2) {
                      const pdx = prevB1.x - prevB2.x;
                      const pdy = prevB1.y - prevB2.y;
                      const pDistSq = pdx * pdx + pdy * pdy;
                      if (pDistSq > 405) {
                        const speed1 = Math.sqrt((b1.x - prevB1.x) ** 2 + (b1.y - prevB1.y) ** 2);
                        const speed2 = Math.sqrt((b2.x - prevB2.x) ** 2 + (b2.y - prevB2.y) ** 2);
                        const totalSpeed = speed1 + speed2;
                        poolAudio.playBallCollision(Math.max(0.15, totalSpeed));

                        // Trigger physically responsive camera shake
                        if (totalSpeed > 0.8) {
                          impactShakeRef.current = Math.min(10.0, impactShakeRef.current + totalSpeed * 1.65);
                        }

                        // Ball contact ripples
                        feltRipplesRef.current.push({
                          x: (b1.x + b2.x) / 2,
                          y: (b1.y + b2.y) / 2,
                          radius: 3,
                          maxRadius: Math.min(26, 11 + totalSpeed * 6),
                          opacity: Math.min(0.75, 0.22 + totalSpeed * 0.12),
                          color: 'rgba(255, 255, 255, 0.45)'
                        });

                        // Collision dust particles
                        const contactX = (b1.x + b2.x) / 2;
                        const contactY = (b1.y + b2.y) / 2;
                        const partCount = Math.min(12, Math.floor(4 + totalSpeed * 1.8));
                        for (let k = 0; k < partCount; k++) {
                          chalkParticlesRef.current.push({
                            x: contactX,
                            y: contactY,
                            vx: (Math.random() - 0.5) * (totalSpeed * 0.4 + 1.2),
                            vy: (Math.random() - 0.5) * (totalSpeed * 0.4 + 1.2),
                            size: Math.random() * 1.6 + 0.5,
                            opacity: 0.8,
                            color: 'rgba(254, 240, 138, 0.75)'
                          });
                        }
                      }
                    }
                  }
                }
              }
            }
            lastCheckedIntegerIdx = indexFloor;
          }

          // Buttery Smooth Linear-Interpolated Position Computations
          const updatedBalls = initialBallsCopy.map((originalBall) => {
            const ballA = frameFloor.find((fb) => fb.id === originalBall.id);
            const ballB = frameCeil.find((fb) => fb.id === originalBall.id);
            if (ballA && ballB) {
              const interpolatedX = ballA.x + (ballB.x - ballA.x) * ratio;
              const interpolatedY = ballA.y + (ballB.y - ballA.y) * ratio;
              const isPocketed = ratio < 0.5 ? ballA.isPocketed : ballB.isPocketed;

              const prevB = animatedBalls.find(ab => ab.id === originalBall.id);
              if (prevB) {
                const dx = interpolatedX - prevB.x;
                const dy = interpolatedY - prevB.y;
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist > 0.04) {
                  if (!ballRotationsRef.current[originalBall.id]) {
                    ballRotationsRef.current[originalBall.id] = {
                      ux: [1, 0, 0],
                      uy: [0, 1, 0],
                      uz: [0, 0, 1],
                      angle: 0,
                      pitch: 0,
                      yaw: 0
                    };
                  }
                  const rot = ballRotationsRef.current[originalBall.id];
                  
                  // Radius of the ball for physical rolling scale
                  const R = originalBall.radius || 10;
                  const dTheta = dist / R;

                  // Direction of rotation axis perpendicular to 2D trajectory path (dx, dy)
                  const ax = -dy / dist;
                  const ay = dx / dist;
                  const az = 0;

                  // Apply Rodrigues' rotation formula to the unit axes vectors
                  const rotateUnitVector = (v: number[]) => {
                    const c = Math.cos(dTheta);
                    const s = Math.sin(dTheta);
                    const dot = v[0] * ax + v[1] * ay + v[2] * az;
                    const cx = ay * v[2] - az * v[1];
                    const cy = az * v[0] - ax * v[2];
                    const cz = ax * v[1] - ay * v[0];

                    const rx = v[0] * c + cx * s + ax * dot * (1 - c);
                    const ry = v[1] * c + cy * s + ay * dot * (1 - c);
                    const rz = v[2] * c + cz * s + az * dot * (1 - c);

                    const len = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
                    return [rx / len, ry / len, rz / len];
                  };

                  rot.ux = rotateUnitVector(rot.ux || [1, 0, 0]);
                  rot.uy = rotateUnitVector(rot.uy || [0, 1, 0]);
                  rot.uz = rotateUnitVector(rot.uz || [0, 0, 1]);

                  rot.angle += dist * 0.12; 
                  rot.pitch += dy * 0.12;
                  rot.yaw += dx * 0.12;
                }
              }
              return {
                ...originalBall,
                x: interpolatedX,
                y: interpolatedY,
                isPocketed: isPocketed,
              };
            }
            return originalBall;
          });
          
          setAnimatedBalls(updatedBalls);
          currentFrameIdx += basePlayMultiplier;
        } else {
          clearInterval(interval);
          setIsAnimating(false);
          onClearFrames(); // clear frames back to state
        }
      }, 16); // ~60 FPS

      return () => clearInterval(interval);
    }
  }, [physicsFrames]);

  // Is scratch available for current user
  useEffect(() => {
    if (roomState.scratchOccurred && isMyTurn) {
      setIsScratchPlacing(true);
      // set placement initialized
      const cueBall = roomState.balls.find((b) => b.id === 0);
      if (cueBall) {
        setPlacedPos({ x: cueBall.x, y: cueBall.y });
      }
    } else {
      setIsScratchPlacing(false);
    }
  }, [roomState.scratchOccurred, isMyTurn, roomState.balls]);

  // Main Canvas Rendering Loop with continuous micro-particle & ripple animations
  useEffect(() => {
    let animationId: number;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const BALL_R = 10;

    // Initialize atmospheric dust specks if empty
    if (dustSpecksRef.current.length === 0) {
      for (let i = 0; i < 15; i++) {
        dustSpecksRef.current.push({
          x: Math.random() * 760 + 20,
          y: Math.random() * 360 + 20,
          vx: (Math.random() - 0.5) * 0.16,
          vy: (Math.random() - 0.5) * 0.16,
          radius: Math.random() * 1.5 + 0.6,
          alpha: Math.random() * 0.28 + 0.12,
          speed: Math.random() * 0.04 + 0.015
        });
      }
    }

    const drawLoop = () => {
      // Clear background
      ctx.clearRect(0, 0, 800, 400);

      // Decay impact cameras shake slightly over time
      impactShakeRef.current = Math.max(0, impactShakeRef.current * 0.88);

      ctx.save();
      if (impactShakeRef.current > 0.05) {
        const sx = (Math.random() - 0.5) * impactShakeRef.current;
        const sy = (Math.random() - 0.5) * impactShakeRef.current;
        ctx.translate(sx, sy);
      }

    // 1. Draw Table Cushion Borders & Luxurious Wood Frame
    // Real mahogany wood rails with 3D bevels and grain linear gradients
    const topRailGrad = ctx.createLinearGradient(0, 0, 800, 20);
    topRailGrad.addColorStop(0, '#100603');
    topRailGrad.addColorStop(0.2, '#2b1207');
    topRailGrad.addColorStop(0.5, '#401d0e');
    topRailGrad.addColorStop(0.8, '#2b1207');
    topRailGrad.addColorStop(1, '#100603');
    
    // Draw outer heavy wooden rails
    ctx.fillStyle = topRailGrad;
    ctx.fillRect(0, 0, 800, 20); // Top wood border
    ctx.fillRect(0, 380, 800, 20); // Bottom wood border
    
    const sideRailGrad = ctx.createLinearGradient(0, 0, 20, 400);
    sideRailGrad.addColorStop(0, '#1a0803');
    sideRailGrad.addColorStop(0.5, '#38160a');
    sideRailGrad.addColorStop(1, '#1a0803');
    ctx.fillStyle = sideRailGrad;
    ctx.fillRect(0, 20, 20, 360); // Left wood border
    ctx.fillRect(780, 20, 20, 360); // Right wood border

    // Draw Realistic Wood Grain Lines inside Wood Frame
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
    ctx.lineWidth = 1;
    // Horizontal grain
    for (let i = 2; i < 18; i += 3) {
      ctx.beginPath();
      ctx.moveTo(20, i);
      ctx.lineTo(780, i);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(20, 380 + i);
      ctx.lineTo(780, 380 + i);
      ctx.stroke();
    }
    // Vertical grain
    for (let i = 2; i < 18; i += 3) {
      ctx.beginPath();
      ctx.moveTo(i, 20);
      ctx.lineTo(i, 380);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(780 + i, 20);
      ctx.lineTo(780 + i, 380);
      ctx.stroke();
    }

    // Specular Bevel Line for 3D Wood Edges
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.strokeRect(1, 1, 798, 398);

    // Golden/Brass Luxury Miter Inlay separating Wood frame from Cushion Felt bounds (1.5px golden bevel)
    ctx.strokeStyle = '#c2780e';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(19, 19, 762, 362);

    // Inner Green Felt Base area with a gorgeous Overhead Spotlight (Radial illumination) + Ambient Sheen
    // Center spotlight source centered overhead at (400, 200).
    const feltSpotlight = ctx.createRadialGradient(400, 200, 40, 400, 200, 520);
    feltSpotlight.addColorStop(0, '#0f9f90'); // Glowing premium teal-emerald lit center
    feltSpotlight.addColorStop(0.3, '#115e56'); // Deep teal-green
    feltSpotlight.addColorStop(0.65, '#0d4f48'); // Shadowy velvet-felt
    feltSpotlight.addColorStop(1, '#08322e'); // Deep rich forest edges

    ctx.fillStyle = feltSpotlight;
    ctx.fillRect(20, 20, 760, 360);

    // Elegant Chalk & Felt Friction Overlay (subtle texture particles)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.015)';
    for (let i = 0; i < 35; i++) {
      const rx = 25 + (i * 47) % 750;
      const ry = 25 + (i * 23) % 350;
      ctx.beginPath();
      ctx.arc(rx, ry, 0.7, 0, Math.PI * 2);
      ctx.fill();
    }

    // DRAW DUAL PROFESSIONAL OVERHEAD LAMP REFLECTIONS on the felt (Translucent capsules)
    // This gives incredible "billiard-room" realism where ceiling fluorescent tubes reflect on the cloth
    ctx.fillStyle = 'rgba(255, 255, 255, 0.02)';
    ctx.beginPath();
    ctx.ellipse(260, 200, 110, 45, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(540, 200, 110, 45, 0, 0, Math.PI * 2);
    ctx.fill();

    // UPDATE & DRAW ACTIVE FELT RIPPLES
    feltRipplesRef.current = feltRipplesRef.current.filter((r) => {
      r.radius += 0.55;
      r.opacity -= 0.015;
      if (r.opacity <= 0 || r.radius >= r.maxRadius) return false;
      
      ctx.save();
      ctx.strokeStyle = r.color.replace(/[\d\.]+\)$/, `${r.opacity})`);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return true;
    });

    // UPDATE & DRAW CLASH / CHALK SPARK PARTICLES
    chalkParticlesRef.current = chalkParticlesRef.current.filter((p) => {
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.size = Math.max(0.1, p.size - 0.012);
      p.opacity -= 0.012;
      if (p.opacity <= 0) return false;

      ctx.save();
      ctx.fillStyle = p.color;
      ctx.globalAlpha = p.opacity;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return true;
    });

    // UPDATE & DRAW DUST SPECKS UNDER THE spotlight (hovering atmosphere)
    dustSpecksRef.current.forEach((d) => {
      d.x += d.vx;
      d.y += d.vy;
      if (d.x < 20) d.x = 780;
      if (d.x > 780) d.x = 20;
      if (d.y < 20) d.y = 380;
      if (d.y > 380) d.y = 20;

      const shineIntensity = 0.15 + Math.sin(Date.now() * d.speed) * 0.08;
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${d.alpha * shineIntensity})`;
      ctx.shadowColor = 'rgba(255, 255, 255, 0.45)';
      ctx.shadowBlur = 4;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    // Cushion Bevel Drop Shadows (Realistic Ambient Occlusion casting onto the felt)
    // Top Cushion Ambient Shadow
    const shadowTop = ctx.createLinearGradient(20, 32, 20, 48);
    shadowTop.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
    shadowTop.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = shadowTop;
    ctx.fillRect(32, 32, 736, 16);

    // Bottom Cushion Ambient Shadow
    const shadowBottom = ctx.createLinearGradient(20, 368, 20, 352);
    shadowBottom.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
    shadowBottom.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = shadowBottom;
    ctx.fillRect(32, 352, 736, 16);

    // Left Cushion Ambient Shadow
    const shadowLeft = ctx.createLinearGradient(32, 20, 48, 20);
    shadowLeft.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
    shadowLeft.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = shadowLeft;
    ctx.fillRect(32, 32, 16, 336);

    // Right Cushion Ambient Shadow
    const shadowRight = ctx.createLinearGradient(768, 20, 752, 20);
    shadowRight.addColorStop(0, 'rgba(0, 0, 0, 0.65)');
    shadowRight.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = shadowRight;
    ctx.fillRect(752, 32, 16, 336);

    // Rail Cushions Felt Surface styling with 3D Depth bevel gradients
    // Top Cushion Bevel
    const topBrush = ctx.createLinearGradient(20, 20, 20, 32);
    topBrush.addColorStop(0, '#0a4234'); // dark underside felt
    topBrush.addColorStop(0.3, '#0f6e56'); // mid
    topBrush.addColorStop(1, '#138b6d'); // lighter face
    ctx.fillStyle = topBrush;
    ctx.beginPath();
    ctx.moveTo(32, 20);
    ctx.lineTo(768, 20);
    ctx.lineTo(752, 32);
    ctx.lineTo(48, 32);
    ctx.closePath();
    ctx.fill();

    // Bottom Cushion Bevel
    const bottomBrush = ctx.createLinearGradient(20, 380, 20, 368);
    bottomBrush.addColorStop(0, '#052920'); // deep dark shadow
    bottomBrush.addColorStop(0.4, '#0b5240');
    bottomBrush.addColorStop(1, '#117b60');
    ctx.fillStyle = bottomBrush;
    ctx.beginPath();
    ctx.moveTo(32, 380);
    ctx.lineTo(768, 380);
    ctx.lineTo(752, 368);
    ctx.lineTo(48, 368);
    ctx.closePath();
    ctx.fill();

    // Left Cushion Bevel
    const leftBrush = ctx.createLinearGradient(20, 20, 32, 20);
    leftBrush.addColorStop(0, '#052920');
    leftBrush.addColorStop(0.4, '#0b5240');
    leftBrush.addColorStop(1, '#117b60');
    ctx.fillStyle = leftBrush;
    ctx.beginPath();
    ctx.moveTo(20, 32);
    ctx.lineTo(20, 368);
    ctx.lineTo(32, 352);
    ctx.lineTo(32, 48);
    ctx.closePath();
    ctx.fill();

    // Right Cushion Bevel
    const rightBrush = ctx.createLinearGradient(780, 20, 768, 20);
    rightBrush.addColorStop(0, '#052920');
    rightBrush.addColorStop(0.4, '#0b5240');
    rightBrush.addColorStop(1, '#117b60');
    ctx.fillStyle = rightBrush;
    ctx.beginPath();
    ctx.moveTo(780, 32);
    ctx.lineTo(780, 368);
    ctx.lineTo(768, 352);
    ctx.lineTo(768, 48);
    ctx.closePath();
    ctx.fill();

    // Draw luxury silver-plated cushion cap lines dividing rail sections
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.5;
    // Top-Center cushion divide
    ctx.beginPath();
    ctx.moveTo(400, 20);
    ctx.lineTo(400, 32);
    ctx.stroke();
    // Bottom-Center cushion divide
    ctx.beginPath();
    ctx.moveTo(400, 368);
    ctx.lineTo(400, 380);
    ctx.stroke();

    // 2. Draw Table diamonds/markers (Gleaming mother-of-pearl diamond inlays)
    const diamondSpacingX = 800 / 8;
    for (let i = 1; i <= 7; i++) {
       if (i !== 4) { // omit center pockets areas
         // Top diamonds
         ctx.save();
         ctx.translate(i * diamondSpacingX, 10);
         ctx.beginPath();
         ctx.moveTo(0, -4);
         ctx.lineTo(3, 0);
         ctx.lineTo(0, 4);
         ctx.lineTo(-3, 0);
         ctx.closePath();
         // Mother of pearl luster gradient
         const pearlGrad = ctx.createRadialGradient(0, 0, 0.5, 0, 0, 4);
         pearlGrad.addColorStop(0, '#ffffff');
         pearlGrad.addColorStop(0.4, '#e2e8f0');
         pearlGrad.addColorStop(1, '#94a3b8');
         ctx.fillStyle = pearlGrad;
         ctx.shadowColor = 'rgba(255, 255, 255, 0.8)';
         ctx.shadowBlur = 5;
         ctx.fill();
         ctx.restore();

         // Bottom diamonds
         ctx.save();
         ctx.translate(i * diamondSpacingX, 390);
         ctx.beginPath();
         ctx.moveTo(0, -4);
         ctx.lineTo(3, 0);
         ctx.lineTo(0, 4);
         ctx.lineTo(-3, 0);
         ctx.closePath();
         ctx.fillStyle = pearlGrad;
         ctx.shadowColor = 'rgba(255, 255, 255, 0.8)';
         ctx.shadowBlur = 5;
         ctx.fill();
         ctx.restore();
       }
    }
    const diamondSpacingY = 400 / 4;
    for (let j = 1; j <= 3; j++) {
      // Left diamonds
      ctx.save();
      ctx.translate(10, j * diamondSpacingY);
      ctx.beginPath();
      ctx.moveTo(-4, 0);
      ctx.lineTo(0, -3);
      ctx.lineTo(4, 0);
      ctx.lineTo(0, 3);
      ctx.closePath();
      const pearlGrad = ctx.createRadialGradient(0, 0, 0.5, 0, 0, 4);
      pearlGrad.addColorStop(0, '#ffffff');
      pearlGrad.addColorStop(0.4, '#e2e8f0');
      pearlGrad.addColorStop(1, '#94a3b8');
      ctx.fillStyle = pearlGrad;
      ctx.shadowColor = 'rgba(255, 255, 255, 0.8)';
      ctx.shadowBlur = 5;
      ctx.fill();
      ctx.restore();

      // Right diamonds
      ctx.save();
      ctx.translate(790, j * diamondSpacingY);
      ctx.beginPath();
      ctx.moveTo(-4, 0);
      ctx.lineTo(0, -3);
      ctx.lineTo(4, 0);
      ctx.lineTo(0, 3);
      ctx.closePath();
      ctx.fillStyle = pearlGrad;
      ctx.shadowColor = 'rgba(255, 255, 255, 0.8)';
      ctx.shadowBlur = 5;
      ctx.fill();
      ctx.restore();
    }

    // 3. Draw The 6 World-Class Pockets (Cast Iron Plate Covers & Mesh Net visual depth)
    const pockets = [
      { x: 22, y: 22, ang: Math.PI * 0.25 }, // TL
      { x: 400, y: 18, ang: Math.PI * 0.5 }, // TC
      { x: 778, y: 22, ang: Math.PI * 0.75 }, // TR
      { x: 22, y: 378, ang: -Math.PI * 0.25 }, // BL
      { x: 400, y: 382, ang: -Math.PI * 0.5 }, // BC
      { x: 778, y: 378, ang: -Math.PI * 0.75 }, // BR
    ];

    pockets.forEach((p) => {
      // A. Outer dark shadow ring underneath iron castings
      ctx.beginPath();
      ctx.arc(p.x, p.y, 27, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
      ctx.fill();

      // B. Specular Chrome/Metallic Corner castings
      // High-pressure polished steel/brass texture
      const pocketPlateGrad = ctx.createRadialGradient(p.x, p.y, 15, p.x, p.y, 25);
      pocketPlateGrad.addColorStop(0, '#1e293b'); // black steel core
      pocketPlateGrad.addColorStop(0.4, '#475569'); // slate iron
      pocketPlateGrad.addColorStop(0.75, '#f1f5f9'); // brilliant specular chrome sheen
      pocketPlateGrad.addColorStop(0.9, '#cbd5e1'); // highlight
      pocketPlateGrad.addColorStop(1, '#1e293b'); // shadowed outer rim

      ctx.beginPath();
      ctx.arc(p.x, p.y, 24, 0, Math.PI * 2);
      ctx.fillStyle = pocketPlateGrad;
      ctx.fill();

      // Add a couple of tiny gold screws on the metal plates to simulate real structural craft
      ctx.fillStyle = 'rgba(217, 119, 6, 0.9)'; // tiny gold screws
      const screwAngs = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
      screwAngs.forEach((sa) => {
        const sx = p.x + Math.cos(sa) * 20.5;
        const sy = p.y + Math.sin(sa) * 20.5;
        ctx.beginPath();
        ctx.arc(sx, sy, 1.2, 0, Math.PI * 2);
        ctx.fill();
      });

      // C. Inner Black Void Leather Nest
      const voidGrad = ctx.createRadialGradient(p.x, p.y, 3, p.x, p.y, 18);
      voidGrad.addColorStop(0, '#000000'); // total absolute velvet darkness
      voidGrad.addColorStop(0.7, '#070a0f'); // heavy stitch-leather
      voidGrad.addColorStop(0.9, '#111827'); // rim highlight
      voidGrad.addColorStop(1, 'rgba(0, 0, 0, 0.85)'); // edge

      ctx.beginPath();
      ctx.arc(p.x, p.y, 18, 0, Math.PI * 2);
      ctx.fillStyle = voidGrad;
      ctx.fill();

      // D. High physical thick rubber pocket linings facing cloth cushions
      ctx.beginPath();
      ctx.arc(p.x, p.y, 18.5, p.ang - 0.75, p.ang + 0.75);
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#05070a';
      ctx.stroke();
    });

    // Draw Luxurious Polished Gold Corner Bracket Plates protecting wood framing
    const cornerPlates = [
      { x: 0, y: 0, w: 25, h: 25, r: 0 },
      { x: 800, y: 0, w: 25, h: 25, r: Math.PI * 0.5 },
      { x: 0, y: 400, w: 25, h: 25, r: -Math.PI * 0.5 },
      { x: 800, y: 400, w: 25, h: 25, r: Math.PI },
    ];
    cornerPlates.forEach((cp) => {
      ctx.save();
      ctx.translate(cp.x, cp.y);
      ctx.rotate(cp.r);
      const brassGrad = ctx.createLinearGradient(0, 0, 20, 20);
      brassGrad.addColorStop(0, '#78350f'); // shadow brass
      brassGrad.addColorStop(0.4, '#fbbf24'); // shiny gold
      brassGrad.addColorStop(0.85, '#fef08a'); // specular glint
      brassGrad.addColorStop(1, '#92400e');
      ctx.fillStyle = brassGrad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(26, 0);
      ctx.bezierCurveTo(24, 15, 15, 24, 0, 26);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });

    // 4. Draw Table Headstring (D-Zone) and Spot Marker with fine luxury details
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(200, 21);
    ctx.lineTo(200, 379);
    ctx.stroke();

    // Center Spot marker (D-spot) with silver outline
    ctx.beginPath();
    ctx.arc(200, 200, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(200, 200, 1.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.fill();

    // Foot spot marker (billiard ball racking spot)
    ctx.beginPath();
    ctx.arc(600, 200, 3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(600, 200, 1, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.fill();

     // 4.5. Render Sinking Balls with Ultimate Realism (Vortex suction, progressive shrinking, and atmospheric pocket-depth shadow overlays)
    sinkingBallsRef.current = sinkingBallsRef.current.filter((sb) => {
      sb.progress += 1;
      if (sb.progress >= sb.maxProgress) return false;

      // Cubic ease-out calculation for smooth decelerating spiral vortex entry
      const t = sb.progress / sb.maxProgress;
      const tEase = 1 - Math.pow(1 - t, 3); // ease out

      // Move the ball dynamically towards the pocket center with spiral/curved path (vortex simulation!)
      const pullForce = tEase;
      const currentX = sb.ball.x + (sb.pocketX - sb.ball.x) * pullForce;
      const currentY = sb.ball.y + (sb.pocketY - sb.ball.y) * pullForce;

      // Realistic scale: shrink ball as it "drops" down into depth of the pocket (z-dimension)
      const scale = 1.0 - tEase * 0.45; // up to 45% smaller

      // Alpha fade: fade out as it sinks deeper into total leather pocket dark area
      const alpha = 1.0 - Math.pow(t, 2); // fast fade-out at the very end

      const px = currentX;
      const py = currentY;
      const r = sb.ball.radius * scale;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Level A: Sinking shadow on pocket leather
      const pocketShadow = ctx.createRadialGradient(px + 1.5, py + 2.0, 1, px + 1.5, py + 2.0, r * 1.5);
      pocketShadow.addColorStop(0, 'rgba(0, 0, 0, 0.85)');
      pocketShadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.beginPath();
      ctx.arc(px + 1.5, py + 2.0, r * 1.5, 0, Math.PI * 2);
      ctx.fillStyle = pocketShadow;
      ctx.fill();

      // Sphere base color path
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = sb.ball.color;
      ctx.fill();

      // Stripe stripe design
      if (sb.ball.type === 'stripe') {
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.clip();

        // Cream base
        ctx.fillStyle = '#fafaf9';
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();

        // Belt curve
        ctx.fillStyle = sb.ball.color;
        ctx.beginPath();
        ctx.ellipse(px, py, r, r * 0.60, Math.PI * 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Render Number Badge
      if (sb.ball.id !== 0 && sb.ball.number !== undefined) {
        ctx.beginPath();
        ctx.arc(px, py, r * 0.42, 0, Math.PI * 2);
        ctx.fillStyle = '#fffaeb';
        ctx.fill();
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 0.5 * scale;
        ctx.stroke();

        ctx.fillStyle = '#1e293b';
        ctx.font = `bold ${Math.max(4, 5.5 * scale)}px "JetBrains Mono", Courier New, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(sb.ball.number), px, py + 0.35);
      }

      // Overlap real Depth black layer simulating how it enters the dark abyss of the hollow pocket
      const levelDarkness = t * 0.92; // up to 92% dark
      const depthShader = ctx.createRadialGradient(px, py, 0, px, py, r);
      depthShader.addColorStop(0, `rgba(0, 0, 0, ${levelDarkness})`);
      depthShader.addColorStop(1, `rgba(0, 0, 0, ${levelDarkness * 1.05})`);
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = depthShader;
      ctx.fill();

      // Overhead glare reflection fade out
      const localSpecular = ctx.createRadialGradient(px - r * 0.35, py - r * 0.35, 0.1, px, py, r);
      localSpecular.addColorStop(0, `rgba(255, 255, 255, ${0.8 * (1 - t * 0.9)})`);
      localSpecular.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = localSpecular;
      ctx.fill();

      ctx.restore();

      return true;
    });

    // 5. Render All Balls using Ultra-Realistic 3D Spherical Glistening Shaders
    animatedBalls.forEach((b) => {
      if (b.isPocketed) return;

      const px = isScratchPlacing && b.id === 0 ? placedPos.x : b.x;
      const py = isScratchPlacing && b.id === 0 ? placedPos.y : b.y;

      // TWO-LAYER 3D CAST SHADOW ON THE FELT
      // Level A: Ambient shadow (blurred large outer layer)
      const outerShadow = ctx.createRadialGradient(px + 2.2, py + 3.2, 1, px + 2.2, py + 3.2, b.radius * 1.6);
      outerShadow.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
      outerShadow.addColorStop(0.4, 'rgba(0, 0, 0, 0.25)');
      outerShadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.beginPath();
      ctx.arc(px + 2.2, py + 3.2, b.radius * 1.6, 0, Math.PI * 2);
      ctx.fillStyle = outerShadow;
      ctx.fill();

      // Level B: Direct contact shadow (tight, very dark layer grounding the sphere)
      ctx.beginPath();
      ctx.arc(px + 0.5, py + 0.8, b.radius * 0.95, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
      ctx.fill();

      // Get stored 3D rotation phase
      if (!ballRotationsRef.current[b.id]) {
        ballRotationsRef.current[b.id] = {
          ux: [1, 0, 0],
          uy: [0, 1, 0],
          uz: [0, 0, 1],
          angle: 0,
          pitch: 0,
          yaw: 0
        };
      }
      const rot = ballRotationsRef.current[b.id];
      const ux = rot.ux || [1, 0, 0];
      const uy = rot.uy || [0, 1, 0];
      const uz = rot.uz || [0, 0, 1];

      // SPHERE BASE & STRIPE GORGEOUS RENDER
      if (b.id !== 0 && b.type === 'stripe') {
        // Stripe ball background is pure cream white ivory
        ctx.beginPath();
        ctx.arc(px, py, b.radius, 0, Math.PI * 2);
        ctx.fillStyle = '#fafaf9';
        ctx.fill();

        // Clip the colored belt to the boundaries of the sphere
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, b.radius, 0, Math.PI * 2);
        ctx.clip();

        // Draw equatorial colored belt (Equatorial normal is local Y axis, world represented by uy)
        const minorRadius = b.radius * Math.abs(uy[2]);
        const beltAngle = Math.atan2(uy[1], uy[0]) + Math.PI / 2;

        ctx.fillStyle = b.color;
        ctx.beginPath();
        ctx.ellipse(px, py, b.radius, minorRadius, beltAngle, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        // Solid or Cue Ball: base is filled with main color
        ctx.beginPath();
        ctx.arc(px, py, b.radius, 0, Math.PI * 2);
        ctx.fillStyle = b.color;
        ctx.fill();
      }

      // If it is a cue ball (id === 0), render high-fidelity "Measle Dots" to make spin visible!
      if (b.id === 0) {
        // A professional Aramith Pro-Cup TV cue ball has 6 red dots at local axes [±1, 0, 0], [0, ±1, 0], [0, 0, ±1]
        const directions = [
          [1, 0, 0], [-1, 0, 0],
          [0, 1, 0], [0, -1, 0],
          [0, 0, 1], [0, 0, -1]
        ];
        directions.forEach((dir) => {
          // World coordinate of this spot: W = lx * ux + ly * uy + lz * uz
          const wx = dir[0] * ux[0] + dir[1] * uy[0] + dir[2] * uz[0];
          const wy = dir[0] * ux[1] + dir[1] * uy[1] + dir[2] * uz[1];
          const wz = dir[0] * ux[2] + dir[1] * uy[2] + dir[2] * uz[2];

          // If facing the camera, draw it
          if (wz > 0) {
            const spotX = px + wx * b.radius;
            const spotY = py + wy * b.radius;
            const spotSize = 1.6 * wz; // scale size based on 3D depth to look rounded
            if (spotSize > 0.25) {
              ctx.beginPath();
              ctx.arc(spotX, spotY, spotSize, 0, Math.PI * 2);
              ctx.fillStyle = '#b91c1c'; // rich professional aramith red
              ctx.fill();
            }
          }
        });
      }

      // 3D SPHERICAL SHADING & VEILS OF THE TABLE REFLECTIONS
      // Overhead specular spot + Ambient green felt glow reflecting upwards onto the bottom of the ball
      const sphereShader = ctx.createRadialGradient(
        px - b.radius * 0.38,
        py - b.radius * 0.38,
        0.5,
        px - b.radius * 0.15,
        py - b.radius * 0.15,
        b.radius
      );
      sphereShader.addColorStop(0, 'rgba(255, 255, 255, 0.85)'); // Hot shiny specular point from overhead light source
      sphereShader.addColorStop(0.25, 'rgba(255, 255, 255, 0.35)'); // Sphere curve transition
      sphereShader.addColorStop(0.55, 'rgba(255, 255, 255, 0)'); // Core pigment
      sphereShader.addColorStop(0.85, 'rgba(0, 0, 0, 0.45)'); // Heavy 3D shadowed underside
      sphereShader.addColorStop(1, 'rgba(15, 118, 110, 0.55)'); // Ambient gorgeous green-felt reflecting glow!

      ctx.beginPath();
      ctx.arc(px, py, b.radius, 0, Math.PI * 2);
      ctx.fillStyle = sphereShader;
      ctx.fill();

      // EXTRA DUAL SPECULAR LIGHTREFLECTION GLINT (Professional "overhead tube light glass-reflection" effect)
      // This is a thin white pill capsule that adds enormous realistic gloss factor!
      ctx.save();
      ctx.translate(px - b.radius * 0.42, py - b.radius * 0.42);
      ctx.rotate(-Math.PI * 0.25);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.beginPath();
      ctx.ellipse(0, 0, 1, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Second soft point light to give volume depth
      ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.beginPath();
      ctx.arc(px - b.radius * 0.1, py - b.radius * 0.55, 1.2, 0, Math.PI * 2);
      ctx.fill();

      // Additional Secondary Sharp Backlight Glare Crescent (For high polished resin look)
      const secondaryGlare = ctx.createLinearGradient(px - b.radius, py - b.radius, px + b.radius, py + b.radius);
      secondaryGlare.addColorStop(0, 'rgba(255, 255, 255, 0)');
      secondaryGlare.addColorStop(0.82, 'rgba(255, 255, 255, 0)');
      secondaryGlare.addColorStop(1, 'rgba(255, 255, 255, 0.3)'); // bottom right crescent glare
      
      ctx.beginPath();
      ctx.arc(px, py, b.radius, 0, Math.PI * 2);
      ctx.fillStyle = secondaryGlare;
      ctx.fill();

      // DRAW NUMBER WITH 3D SPHERE ALIGNED PLACEMENT & CONCENTRIC GOLD/DARK RING (Omit cue ball, id 0)
      if (b.id !== 0) {
        // We have two badges: Front at local [0, 0, 1] and Back at local [0, 0, -1]
        const badgeDirs = [
          { sign: 1 },
          { sign: -1 }
        ];

        badgeDirs.forEach(({ sign }) => {
          // World coordinate of this badge: W = sign * uz (since badges are at local [0, 0, ±1])
          const wx = sign * uz[0];
          const wy = sign * uz[1];
          const wz = sign * uz[2];

          if (wz > 0.15) {
            const badgeX = px + wx * b.radius * 0.92; // shift to follow sphere curvature perfectly
            const badgeY = py + wy * b.radius * 0.92;
            
            // Text orientation in screen space: derived from local upper axis uy
            const textAngle = Math.atan2(uy[1], uy[0]) - Math.PI / 2;

            ctx.save();
            ctx.translate(badgeX, badgeY);
            ctx.rotate(textAngle);

            // Draw crisp circular badge for number (oval-warped by 3D spherical foreshortening)
            ctx.beginPath();
            ctx.ellipse(0, 0, 4.2, 4.2 * wz, 0, 0, Math.PI * 2);
            ctx.fillStyle = '#fffaeb'; // Elegant cream-colored badge
            ctx.fill();

            // Elegant tiny border around the number container
            ctx.strokeStyle = 'rgba(0, 0, 0, 0.15)';
            ctx.lineWidth = 0.5;
            ctx.stroke();

            // 3D lettering indentation and crisp text
            ctx.scale(1, wz); // scale vertical text coordinate for 3D perspective warping

            ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
            ctx.font = 'bold 6.2px "JetBrains Mono", Courier New, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(b.number), 0.3, 0.5); // text shadow

            ctx.fillStyle = '#0f172a'; // true rich solid black ink
            ctx.fillText(String(b.number), 0, 0);
            ctx.restore();
          }
        });
      }
    });

    // 6. Draw Glowing Trajectory Laser Guide Lines & Cue Stick Shadow
    if (isMyTurn && !isAnimating && !roomState.scratchOccurred) {
      const cueBall = animatedBalls.find((b) => b.id === 0);
      if (cueBall && !cueBall.isPocketed) {
        const aimDx = Math.cos(aimAngle);
        const aimDy = Math.sin(aimAngle);

        const radius = 10;
        const minX = 20 + radius;
        const maxX = 780 - radius;
        const minY = 20 + radius;
        const maxY = 380 - radius;

        let tMin = Infinity;
        let pType: 'cushion' | 'ball' | 'none' = 'none';
        let cushionNormalX = 0;
        let cushionNormalY = 0;
        let targetBallObj: Ball | null = null;

        // A. Intersection with table bounds cushions
        if (aimDx > 0) {
          const t = (maxX - cueBall.x) / aimDx;
          if (t > 0 && t < tMin) {
            tMin = t;
            pType = 'cushion';
            cushionNormalX = -1;
            cushionNormalY = 0;
          }
        } else if (aimDx < 0) {
          const t = (minX - cueBall.x) / aimDx;
          if (t > 0 && t < tMin) {
            tMin = t;
            pType = 'cushion';
            cushionNormalX = 1;
            cushionNormalY = 0;
          }
        }
        if (aimDy > 0) {
          const t = (maxY - cueBall.y) / aimDy;
          if (t > 0 && t < tMin) {
            tMin = t;
            pType = 'cushion';
            cushionNormalX = 0;
            cushionNormalY = -1;
          }
        } else if (aimDy < 0) {
          const t = (minY - cueBall.y) / aimDy;
          if (t > 0 && t < tMin) {
            tMin = t;
            pType = 'cushion';
            cushionNormalX = 0;
            cushionNormalY = 1;
          }
        }

        // B. Intersection with any target balls on the felt
        for (let idx = 0; idx < animatedBalls.length; idx++) {
          const b = animatedBalls[idx];
          if (b.id === 0 || b.isPocketed) continue;
          const ocX = cueBall.x - b.x;
          const ocY = cueBall.y - b.y;
          const bGrad = 2 * (aimDx * ocX + aimDy * ocY);
          const cGrad = ocX * ocX + ocY * ocY - 400; // Combined radius squared (R_cue + R_target)^2 = 20^2 = 400
          const discriminant = bGrad * bGrad - 4 * cGrad;
          if (discriminant >= 0) {
            const t1 = (-bGrad - Math.sqrt(discriminant)) / 2;
            if (t1 > 0.001 && t1 < tMin) {
              tMin = t1;
              pType = 'ball';
              targetBallObj = b;
            }
          }
        }

        if (tMin === Infinity || tMin > 1000) {
          tMin = 240;
        }

        // Apply difficulty scaling to trace limits
        let drawTMin = tMin;
        if (difficulty === 'hard') {
          drawTMin = Math.min(tMin, 85); // 85px short line of sight for ultimate professional realism
        }

        const contactX = cueBall.x + aimDx * drawTMin;
        const contactY = cueBall.y + aimDy * drawTMin;

        // DRAW MULTI-LAYER GLOWING NEON LASER TRAJECTORY PATH (Outer light haze + sharp interior beam)
        // Draw Wide glowing pulse halo
        ctx.save();
        ctx.shadowColor = '#d97706';
        ctx.shadowBlur = 12;
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.16)';
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.moveTo(cueBall.x, cueBall.y);
        ctx.lineTo(contactX, contactY);
        ctx.stroke();
        ctx.restore();

        // Draw Sharp high-precision core beam
        ctx.save();
        ctx.strokeStyle = '#f59e0b'; // gleaming gold
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(cueBall.x, cueBall.y);
        ctx.lineTo(contactX, contactY);
        ctx.stroke();
        ctx.restore();

        if (difficulty !== 'hard') {
          // Animated target pulse rings radiating from collision points
          const pulseCycle = (Date.now() % 1200) / 1200;
          ctx.beginPath();
          ctx.arc(contactX, contactY, radius + pulseCycle * 7, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(245, 158, 11, ${0.5 * (1 - pulseCycle)})`;
          ctx.lineWidth = 1.4;
          ctx.stroke();

          // Draw glassy ghost ball positioned exactly at target contact intersection point
          ctx.beginPath();
          ctx.arc(contactX, contactY, radius, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          
          const glassSpot = ctx.createRadialGradient(
            contactX - radius * 0.3, contactY - radius * 0.3, 0.5,
            contactX, contactY, radius
          );
          glassSpot.addColorStop(0, 'rgba(255, 255, 255, 0.3)');
          glassSpot.addColorStop(0.5, 'rgba(255, 255, 255, 0.05)');
          glassSpot.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = glassSpot;
          ctx.fill();

          // Collision Node center bead
          ctx.beginPath();
          ctx.arc(contactX, contactY, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = '#f59e0b';
          ctx.fill();
        }

        // CUESTICK REFLECTED TRAJECTORY DEFLECTIONS (Cushions or other spheres)
        if (pType === 'cushion' && difficulty !== 'hard') {
          // Bounce path off rail cushion
          const refDx = aimDx - 2 * (aimDx * cushionNormalX + aimDy * cushionNormalY) * cushionNormalX;
          const refDy = aimDy - 2 * (aimDx * cushionNormalX + aimDy * cushionNormalY) * cushionNormalY;

          // Apply ENGLISH side spin rebound angle deviation to the first bounce
          let curDx = refDx;
          let curDy = refDy;
          if (cushionNormalY !== 0) {
            curDx += spinX * 0.45 * (-cushionNormalY);
          } else if (cushionNormalX !== 0) {
            curDy += spinX * 0.45 * cushionNormalX;
          }

          // Normalize the post-spin trajectory vector
          const curMag = Math.sqrt(curDx * curDx + curDy * curDy) || 1;
          curDx /= curMag;
          curDy /= curMag;

          let currentX = contactX;
          let currentY = contactY;

          const bouncePoints = [{ x: cueBall.x, y: cueBall.y }, { x: contactX, y: contactY }];
          const maxBounces = difficulty === 'medium' ? 2 : 4; // Trace up to 4 segments (3 bounces) for maximum pro level guidance, 2 segments (1 bounce) in medium
          let totalLengthLeft = difficulty === 'medium' ? 65 : 450; // Total trajectory distance tracing limit

          for (let bIndex = 0; bIndex < maxBounces - 1; bIndex++) {
            let tMinB = Infinity;
            let nextNormalX = 0;
            let nextNormalY = 0;

            if (curDx > 0) {
              const t = (maxX - currentX) / curDx;
              if (t > 0.001 && t < tMinB) {
                tMinB = t;
                nextNormalX = -1;
                nextNormalY = 0;
              }
            } else if (curDx < 0) {
              const t = (minX - currentX) / curDx;
              if (t > 0.001 && t < tMinB) {
                tMinB = t;
                nextNormalX = 1;
                nextNormalY = 0;
              }
            }

            if (curDy > 0) {
              const t = (maxY - currentY) / curDy;
              if (t > 0.001 && t < tMinB) {
                tMinB = t;
                nextNormalX = 0;
                nextNormalY = -1;
              }
            } else if (curDy < 0) {
              const t = (minY - currentY) / curDy;
              if (t > 0.001 && t < tMinB) {
                tMinB = t;
                nextNormalX = 0;
                nextNormalY = 1;
              }
            }

            if (tMinB === Infinity || tMinB > 1000) {
              break;
            }

            const stepLen = Math.min(tMinB, totalLengthLeft);
            const nextX = currentX + curDx * stepLen;
            const nextY = currentY + curDy * stepLen;

            bouncePoints.push({ x: nextX, y: nextY });
            totalLengthLeft -= stepLen;
            if (totalLengthLeft <= 0) break;

            if (stepLen < tMinB) {
              break; // tracking reached trace range limit
            }

            // Reflect for the next segment if there is still tracing distance left
            const newRefDx = curDx - 2 * (curDx * nextNormalX + curDy * nextNormalY) * nextNormalX;
            const newRefDy = curDy - 2 * (curDx * nextNormalX + curDy * nextNormalY) * nextNormalY;
            curDx = newRefDx;
            curDy = newRefDy;
            currentX = nextX;
            currentY = nextY;
          }

          // Render the entire multi-reflection cue ball guide path
          ctx.save();
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.16)';
          ctx.lineWidth = 4.5;
          ctx.shadowColor = '#d97706';
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.moveTo(bouncePoints[0].x, bouncePoints[0].y);
          for (let i = 1; i < bouncePoints.length; i++) {
            ctx.lineTo(bouncePoints[i].x, bouncePoints[i].y);
          }
          ctx.stroke();
          ctx.restore();

          // Precise core segmented line with gold gradient aesthetics
          ctx.save();
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = '#f59e0b';
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(bouncePoints[0].x, bouncePoints[0].y);
          for (let i = 1; i < bouncePoints.length; i++) {
            ctx.lineTo(bouncePoints[i].x, bouncePoints[i].y);
          }
          ctx.stroke();
          ctx.restore();

          // Render concentric glowing node beads at each rail deflection
          for (let i = 1; i < bouncePoints.length; i++) {
            const bp = bouncePoints[i];
            const bpPulse = ((Date.now() + i * 250) % 1100) / 1100;
            
            ctx.save();
            ctx.beginPath();
            ctx.arc(bp.x, bp.y, 4 + bpPulse * 5, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(245, 158, 11, ${0.45 * (1 - bpPulse)})`;
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(bp.x, bp.y, 2.5, 0, Math.PI * 2);
            ctx.fillStyle = '#f59e0b';
            ctx.fill();

            // Render cushion bounce tags "BANK X" 
            if (difficulty === 'easy') {
              ctx.fillStyle = '#fffaeb';
              ctx.font = 'bold 7px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              ctx.shadowColor = 'rgba(0, 0, 0, 0.95)';
              ctx.shadowBlur = 3;
              ctx.fillText(`BANK ${i}`, bp.x, bp.y < 35 ? bp.y + 12 : bp.y - 8);
            }
            ctx.restore();
          }
        } else if (pType === 'ball' && targetBallObj && difficulty !== 'hard') {
          // Ball to Ball displacement deflected routing paths
          const phiDx = targetBallObj.x - contactX;
          const phiDy = targetBallObj.y - contactY;
          const phiDist = Math.sqrt(phiDx * phiDx + phiDy * phiDy) || 1;
          const phiNormX = phiDx / phiDist;
          const phiNormY = phiDy / phiDist;

          // Compute cut angle in degrees for pro telemetry
          const cosCut = aimDx * phiNormX + aimDy * phiNormY;
          const cutAngleRad = Math.acos(Math.max(-1, Math.min(1, cosCut)));
          const cutAngleDeg = Math.round((cutAngleRad * 180) / Math.PI);

          // Calculate Target Ball's trajectory to cushions to make it continuous and highly precise
          let tcMin = Infinity;
          let targetCushionNormalX = 0;
          let targetCushionNormalY = 0;

          if (phiNormX > 0) {
            const t = (maxX - targetBallObj.x) / phiNormX;
            if (t > 0 && t < tcMin) {
              tcMin = t;
              targetCushionNormalX = -1;
              targetCushionNormalY = 0;
            }
          } else if (phiNormX < 0) {
            const t = (minX - targetBallObj.x) / phiNormX;
            if (t > 0 && t < tcMin) {
              tcMin = t;
              targetCushionNormalX = 1;
              targetCushionNormalY = 0;
            }
          }
          if (phiNormY > 0) {
            const t = (maxY - targetBallObj.y) / phiNormY;
            if (t > 0 && t < tcMin) {
              tcMin = t;
              targetCushionNormalX = 0;
              targetCushionNormalY = -1;
            }
          } else if (phiNormY < 0) {
            const t = (minY - targetBallObj.y) / phiNormY;
            if (t > 0 && t < tcMin) {
              tcMin = t;
              targetCushionNormalX = 0;
              targetCushionNormalY = 1;
            }
          }

          if (tcMin === Infinity || tcMin > 1000) {
            tcMin = 150; // fallback length
          }

          if (difficulty === 'medium') {
            tcMin = Math.min(tcMin, 65); // Short direct impact guidelines for intermediate realistic guidance
          }

          const targetContactX = targetBallObj.x + phiNormX * tcMin;
          const targetContactY = targetBallObj.y + phiNormY * tcMin;

          // Check if Target Ball's line of sight intersects any of the 6 pocket centers
          const pockets = [
            { id: 'TL', x: 22, y: 22 },
            { id: 'TC', x: 400, y: 18 },
            { id: 'TR', x: 778, y: 22 },
            { id: 'BL', x: 22, y: 378 },
            { id: 'BC', x: 400, y: 382 },
            { id: 'BR', x: 778, y: 378 },
          ];

          let targetPocket = null;

          // Render Target Ball Primary path
          ctx.save();
          ctx.shadowColor = '#059669';
          ctx.shadowBlur = 8;
          ctx.strokeStyle = 'rgba(16, 185, 129, 0.18)';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(targetBallObj.x, targetBallObj.y);
          ctx.lineTo(targetContactX, targetContactY);
          ctx.stroke();

          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(targetBallObj.x, targetBallObj.y);
          ctx.lineTo(targetContactX, targetContactY);
          ctx.stroke();
          ctx.restore();

          // If no pocket hit, draw cushion deflection bounce path for the target ball (Multi-Reflection Bank shoot trajectory! - Easy mode only)
          if (!targetPocket && tcMin !== Infinity && difficulty === 'easy') {
            const firstTargetRefDx = phiNormX - 2 * (phiNormX * targetCushionNormalX + phiNormY * targetCushionNormalY) * targetCushionNormalX;
            const firstTargetRefDy = phiNormY - 2 * (phiNormX * targetCushionNormalX + phiNormY * targetCushionNormalY) * targetCushionNormalY;

            let curTDx = firstTargetRefDx;
            let curTDy = firstTargetRefDy;
            let currentTX = targetContactX;
            let currentTY = targetContactY;
            let activeTargetNormalX = targetCushionNormalX;
            let activeTargetNormalY = targetCushionNormalY;

            const targetPoints = [{ x: targetBallObj.x, y: targetBallObj.y }, { x: targetContactX, y: targetContactY }];
            let targetPocketOnBank = null;

            // Trace second segment
            let tMinT2 = Infinity;
            let nextTNormalX = 0;
            let nextTNormalY = 0;

            if (curTDx > 0) {
              const t = (maxX - currentTX) / curTDx;
              if (t > 0.001 && t < tMinT2) {
                tMinT2 = t;
                nextTNormalX = -1;
                nextTNormalY = 0;
              }
            } else if (curTDx < 0) {
              const t = (minX - currentTX) / curTDx;
              if (t > 0.001 && t < tMinT2) {
                tMinT2 = t;
                nextTNormalX = 1;
                nextTNormalY = 0;
              }
            }

            if (curTDy > 0) {
              const t = (maxY - currentTY) / curTDy;
              if (t > 0.001 && t < tMinT2) {
                tMinT2 = t;
                nextTNormalX = 0;
                nextTNormalY = -1;
              }
            } else if (curTDy < 0) {
              const t = (minY - currentTY) / curTDy;
              if (t > 0.001 && t < tMinT2) {
                tMinT2 = t;
                nextTNormalX = 0;
                nextTNormalY = 1;
              }
            }

            if (tMinT2 !== Infinity && tMinT2 > 0) {
              const tContactX2 = currentTX + curTDx * tMinT2;
              const tContactY2 = currentTY + curTDy * tMinT2;

              targetPoints.push({ x: tContactX2, y: tContactY2 });

              // We trace a THIRD bank segment too for extra visual assistance !
              const curTDx3 = curTDx - 2 * (curTDx * nextTNormalX + curTDy * nextTNormalY) * nextTNormalX;
              const curTDy3 = curTDy - 2 * (curTDx * nextTNormalX + curTDy * nextTNormalY) * nextTNormalY;

              let tMinT3 = Infinity;
              let nextTNormalX3 = 0;
              let nextTNormalY3 = 0;

              if (curTDx3 > 0) {
                const t = (maxX - tContactX2) / curTDx3;
                if (t > 0.001 && t < tMinT3) { tMinT3 = t; nextTNormalX3 = -1; nextTNormalY3 = 0; }
              } else if (curTDx3 < 0) {
                const t = (minX - tContactX2) / curTDx3;
                if (t > 0.001 && t < tMinT3) { tMinT3 = t; nextTNormalX3 = 1; nextTNormalY3 = 0; }
              }
              if (curTDy3 > 0) {
                const t = (maxY - tContactY2) / curTDy3;
                if (t > 0.001 && t < tMinT3) { tMinT3 = t; nextTNormalX3 = 0; nextTNormalY3 = -1; }
              } else if (curTDy3 < 0) {
                const t = (minY - tContactY2) / curTDy3;
                if (t > 0.001 && t < tMinT3) { tMinT3 = t; nextTNormalX3 = 0; nextTNormalY3 = 1; }
              }

              if (tMinT3 !== Infinity && tMinT3 > 0) {
                const tContactX3 = tContactX2 + curTDx3 * Math.min(tMinT3, 110);
                const tContactY3 = tContactY2 + curTDy3 * Math.min(tMinT3, 110);
                targetPoints.push({ x: tContactX3, y: tContactY3 });
              }
            }

            // Draw multi-bounce path for the target ball
            ctx.save();
            ctx.shadowColor = '#059669';
            ctx.shadowBlur = 6;
            ctx.strokeStyle = 'rgba(16, 185, 129, 0.3)';
            ctx.lineWidth = 2;
            ctx.setLineDash([3, 2.5]);
            ctx.beginPath();
            ctx.moveTo(targetPoints[0].x, targetPoints[0].y);
            for (let i = 1; i < targetPoints.length; i++) {
              ctx.lineTo(targetPoints[i].x, targetPoints[i].y);
            }
            ctx.stroke();
            ctx.restore();

            // Render cushion bounce rings & contact point nodes
            for (let i = 1; i < targetPoints.length; i++) {
              const tp = targetPoints[i];
              ctx.save();
              ctx.beginPath();
              ctx.arc(tp.x, tp.y, 3, 0, Math.PI * 2);
              ctx.fillStyle = '#10b981';
              ctx.fill();
              ctx.restore();
            }
          }

          // Render Cue Ball tangent vector deflection path (gold/yellow deflection) with secondary wall bounce check too!
          let perpDx = -phiNormY;
          let perpDy = phiNormX;
          const dot = aimDx * perpDx + aimDy * perpDy;
          if (dot < 0) {
            perpDx = phiNormY;
            perpDy = -phiNormX;
          }

          // Calculate Cue Ball tangent path projection to boundaries
          let tpMin = Infinity;
          let tangentCushionNormalX = 0;
          let tangentCushionNormalY = 0;

          if (perpDx > 0) {
            const t = (maxX - contactX) / perpDx;
            if (t > 0 && t < tpMin) {
              tpMin = t;
              tangentCushionNormalX = -1;
              tangentCushionNormalY = 0;
            }
          } else if (perpDx < 0) {
            const t = (minX - contactX) / perpDx;
            if (t > 0 && t < tpMin) {
              tpMin = t;
              tangentCushionNormalX = 1;
              tangentCushionNormalY = 0;
            }
          }
          if (perpDy > 0) {
            const t = (maxY - contactY) / perpDy;
            if (t > 0 && t < tpMin) {
              tpMin = t;
              tangentCushionNormalX = 0;
              tangentCushionNormalY = -1;
            }
          } else if (perpDy < 0) {
            const t = (minY - contactY) / perpDy;
            if (t > 0 && t < tpMin) {
              tpMin = t;
              tangentCushionNormalX = 0;
              tangentCushionNormalY = 1;
            }
          }

          if (tpMin === Infinity || tpMin > 1000) {
            tpMin = 65;
          }

          if (difficulty === 'medium') {
            tpMin = Math.min(tpMin, 50); // Short direct impact tangent line for semi-realistic guidance
          }

          const tangentContactX = contactX + perpDx * tpMin;
          const tangentContactY = contactY + perpDy * tpMin;

          // Draw first tier deflection line for Cue Ball (curving if spinY is active)
          ctx.save();
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
          ctx.lineWidth = 1.3;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(contactX, contactY);
          if (spinY !== 0 && difficulty === 'easy') {
            // Draw a high-quality quadratic curved guide representing Follow (spinY > 0) or Draw (spinY < 0) dynamic bends! (Easy only)
            const midX = (contactX + tangentContactX) / 2;
            const midY = (contactY + tangentContactY) / 2;
            // Displacement along the original aim shot axis
            const bendAmt = spinY * 40;
            const ctrlX = midX + aimDx * bendAmt;
            const ctrlY = midY + aimDy * bendAmt;
            ctx.quadraticCurveTo(ctrlX, ctrlY, tangentContactX, tangentContactY);
          } else {
            ctx.lineTo(tangentContactX, tangentContactY);
          }
          ctx.stroke();

          // Draw second tier cue ball reflection off the rail cushion, factoring in dynamic side spin (English) (Multi-Reflection trajectory) - Easy Only
          if (tpMin < 200 && tpMin > 1 && difficulty === 'easy') {
            let tangRefDx = perpDx - 2 * (perpDx * tangentCushionNormalX + perpDy * tangentCushionNormalY) * tangentCushionNormalX;
            let tangRefDy = perpDy - 2 * (perpDx * tangentCushionNormalX + perpDy * tangentCushionNormalY) * tangentCushionNormalY;

            // Apply ENGLISH angle deviation to post-bounce line of sight to make game elements extremely professional!
            if (tangentCushionNormalY !== 0) {
              // horizontal cushion impact: side-spin deflects along horizontal axis (factor of vertical rebound normal)
              // If hitting top cushion (normalY = -1), spinX > 0 pushes it right. If bottom (normalY = 1), spinX > 0 pushes it left.
              tangRefDx += spinX * 0.45 * (-tangentCushionNormalY);
            } else if (tangentCushionNormalX !== 0) {
              // vertical cushion impact: side-spin deflects along vertical axis
              // If hitting left cushion (normalX = 1), spinX > 0 pushes it up (negative Y). If right (normalX = -1), spinX > 0 pushes it down (positive Y).
              tangRefDy += spinX * 0.45 * tangentCushionNormalX;
            }

            // Normalize deviated post-spin vector
            const tangMag = Math.sqrt(tangRefDx * tangRefDx + tangRefDy * tangRefDy) || 1;
            tangRefDx /= tangMag;
            tangRefDy /= tangMag;

            const tangentPoints = [{ x: contactX, y: contactY }, { x: tangentContactX, y: tangentContactY }];
            let curCdx = tangRefDx;
            let curCdy = tangRefDy;
            let curCX = tangentContactX;
            let curCY = tangentContactY;

            const maxTangBounces = 3; // Trace up to 3 segments (2 bounces) for post-collision tangent movement
            let totalLengthLeft = 320;

            for (let bIndex = 0; bIndex < maxTangBounces - 1; bIndex++) {
              let tMinB = Infinity;
              let nextNormalX = 0;
              let nextNormalY = 0;

              if (curCdx > 0) {
                const t = (maxX - curCX) / curCdx;
                if (t > 0.001 && t < tMinB) { tMinB = t; nextNormalX = -1; nextNormalY = 0; }
              } else if (curCdx < 0) {
                const t = (minX - curCX) / curCdx;
                if (t > 0.001 && t < tMinB) { tMinB = t; nextNormalX = 1; nextNormalY = 0; }
              }

              if (curCdy > 0) {
                const t = (maxY - curCY) / curCdy;
                if (t > 0.001 && t < tMinB) { tMinB = t; nextNormalX = 0; nextNormalY = -1; }
              } else if (curCdy < 0) {
                const t = (minY - curCY) / curCdy;
                if (t > 0.001 && t < tMinB) { tMinB = t; nextNormalX = 0; nextNormalY = 1; }
              }

              if (tMinB === Infinity || tMinB > 1000) {
                break;
              }

              const stepLen = Math.min(tMinB, totalLengthLeft);
              const nextX = curCX + curCdx * stepLen;
              const nextY = curCY + curCdy * stepLen;

              tangentPoints.push({ x: nextX, y: nextY });
              totalLengthLeft -= stepLen;
              if (totalLengthLeft <= 0) break;

              if (stepLen < tMinB) {
                break;
              }

              // Reflect for the next segment
              const newRefDx = curCdx - 2 * (curCdx * nextNormalX + curCdy * nextNormalY) * nextNormalX;
              const newRefDy = curCdy - 2 * (curCdx * nextNormalX + curCdy * nextNormalY) * nextNormalY;
              curCdx = newRefDx;
              curCdy = newRefDy;
              curCX = nextX;
              curCY = nextY;
            }

            ctx.save();
            ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
            ctx.lineWidth = 1.1;
            ctx.setLineDash([1.5, 2]);
            ctx.beginPath();
            ctx.moveTo(tangentPoints[1].x, tangentPoints[1].y);
            for (let i = 2; i < tangentPoints.length; i++) {
              ctx.lineTo(tangentPoints[i].x, tangentPoints[i].y);
            }
            ctx.stroke();

            // Contact nodes for secondary tangent bounces
            for (let i = 1; i < tangentPoints.length; i++) {
              const tp = tangentPoints[i];
              ctx.beginPath();
              ctx.arc(tp.x, tp.y, 2.5, 0, Math.PI * 2);
              ctx.fillStyle = '#f59e0b';
              ctx.fill();
            }
            ctx.restore();
          }
          ctx.restore();

          // Render telemetry labels overlay on top of the contact point (Cut angle, Straight score, etc)
          ctx.save();
          ctx.fillStyle = '#fffaeb';
          ctx.font = 'bold 8.5px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
          ctx.shadowBlur = 4;
          
          let angleText = `${cutAngleDeg}° Cut`;
          if (cutAngleDeg < 3.5) angleText = "Straight Shot (مباشر)";
          else if (cutAngleDeg > 78) angleText = "Thin Cut (رقيق جداً)";
          
          ctx.fillText(angleText, contactX, contactY - 15);
          ctx.restore();
        }

        // 7. Render Magnificent Wooden Graduated Cue Stick WITH FLOATING GAP CAST SHADOW
        // Physical stick pullback clearance
        const stickDist = 18 + (shotPower / 100) * 105; 
        const stickLength = 250;
        
        const stickBackX = cueBall.x - aimDx * (stickDist + stickLength);
        const stickBackY = cueBall.y - aimDy * (stickDist + stickLength);
        const stickTipX = cueBall.x - aimDx * stickDist;
        const stickTipY = cueBall.y - aimDy * stickDist;

        // HIGH END CUE STICK FLOATING SHADOW (Casts further offset based on dynamic height, simulating lift!)
        // The shadow should shift away by ~14px with realistic high blur
        const shadowOffsetDistance = 15; 
        const shadowBlurStrength = 6;
        const shadowTipX = stickTipX + aimDy * shadowOffsetDistance + 2;
        const shadowTipY = stickTipY - aimDx * shadowOffsetDistance + 3;
        const shadowBackX = stickBackX + aimDy * shadowOffsetDistance + 2;
        const shadowBackY = stickBackY - aimDx * shadowOffsetDistance + 3;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(shadowBackX, shadowBackY);
        ctx.lineTo(shadowTipX, shadowTipY);
        ctx.lineWidth = 5;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)'; // soft ambient shadow casting
        ctx.lineCap = 'round';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = shadowBlurStrength;
        ctx.stroke();
        ctx.restore();

        // DRAW ELEGANT MULTI-GRADIENT TAPERING WOOD CUESTICK
        // Professional cue sticks taper from thick grip back butt to narrow front tip.
        // We will draw customized polygons for the stick segments representing different materials:
        // A. Grip Butt section (Ebony wood with gold wrap / Irish Linen thread textures)
        // B. Shaft maple wood taper
        // C. Clean white bone joints & joints caps
        // D. Blue chalked tip

        const stickNormX = -aimDy; // normal vector perpendicular to aim direction
        const stickNormY = aimDx; 

        const drawSegment = (startX: number, startY: number, endX: number, endY: number, startW: number, endW: number, style: any) => {
          ctx.save();
          ctx.fillStyle = style;
          ctx.beginPath();
          ctx.moveTo(startX - stickNormX * startW, startY - stickNormY * startW);
          ctx.lineTo(endX - stickNormX * endW, endY - stickNormY * endW);
          ctx.lineTo(endX + stickNormX * endW, endY + stickNormY * endW);
          ctx.lineTo(startX + stickNormX * startW, startY + stickNormY * startW);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        };

        // Define wood linear gradients that reflect cylindrical round lighting shadows on top (specular sheen)
        const getCylinderGrad = (sx: number, sy: number, ex: number, ey: number, color1: string, color2: string, color3: string) => {
          const lG = ctx.createLinearGradient(
            sx - stickNormX * 4, sy - stickNormY * 4,
            sx + stickNormX * 4, sy + stickNormY * 4
          );
          lG.addColorStop(0, color1); // shaded edge
          lG.addColorStop(0.3, color2); // highlight
          lG.addColorStop(0.7, color2);
          lG.addColorStop(1, color3); // bottom shadow
          return lG;
        };

        const buttLen = stickLength * 0.35;
        const Joint1X = stickBackX + aimDx * buttLen;
        const Joint1Y = stickBackY + aimDy * buttLen;

        const shaftLen = stickLength * 0.58;
        const Joint2X = Joint1X + aimDx * shaftLen;
        const Joint2Y = Joint1Y + aimDy * shaftLen;

        const Joint3X = Joint2X + aimDx * (stickLength * 0.05);	// ivory collar ferrule
        const Joint3Y = Joint2Y + aimDy * (stickLength * 0.05);

        // 1. Butt section: Rich Premium Dark Rosewood Ebony Core with golden leather wraps
        const buttGrad = getCylinderGrad(stickBackX, stickBackY, Joint1X, Joint1Y, '#110602', '#3f1a0d', '#1a0a04');
        drawSegment(stickBackX, stickBackY, Joint1X, Joint1Y, 5.0, 4.3, buttGrad);

        // Draw a golden ring inlay separating the butt grip from shaft wood
        const goldRingGrad = getCylinderGrad(Joint1X, Joint1Y, Joint1X + aimDx * 2, Joint1Y + aimDy * 2, '#78350f', '#fef08a', '#92400e');
        drawSegment(Joint1X, Joint1Y, Joint1X + aimDx * 2, Joint1Y + aimDy * 2, 4.3, 4.2, goldRingGrad);

        // 2. Shaft section: Sleek pale Canadian blonde maple tapered nicely
        const mapleGrad = getCylinderGrad(Joint1X + aimDx * 2, Joint1Y + aimDy * 2, Joint2X, Joint2Y, '#a16207', '#fef08a', '#ca8a04');
        drawSegment(Joint1X + aimDx * 2, Joint1Y + aimDy * 2, Joint2X, Joint2Y, 4.2, 3.2, mapleGrad);

        // 3. Bone Ivory Ferrule joint cap
        const boneGrad = getCylinderGrad(Joint2X, Joint2Y, Joint3X, Joint3Y, '#e2e8f0', '#ffffff', '#cbd5e1');
        drawSegment(Joint2X, Joint2Y, Joint3X, Joint3Y, 3.2, 3.0, boneGrad);

        // 4. Pressed leather cue tip styled with high grade blue chalk residue!
        const chalkTipX = Joint3X + aimDx * 3.5;
        const chalkTipY = Joint3Y + aimDy * 3.5;
        const chalkGrad = getCylinderGrad(Joint3X, Joint3Y, chalkTipX, chalkTipY, '#3b82f6', '#93c5fd', '#1d4ed8');
        drawSegment(Joint3X, Joint3Y, chalkTipX, chalkTipY, 3.0, 2.9, chalkGrad);

        // 7.5. Dynamic premium interactive HUD directly on cue ball
        if (isPulling) {
          const progress = shotPower / 100;
          
          // Draw a background circular tracker ring around cue ball
          ctx.beginPath();
          ctx.arc(cueBall.x, cueBall.y, 25, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.5)';
          ctx.lineWidth = 5;
          ctx.stroke();

          // Draw charging power ring arc (starts at top -Math.PI / 2)
          ctx.beginPath();
          ctx.arc(cueBall.x, cueBall.y, 25, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
          
          let ringColor = '#10b981'; // emerald green (soft charge)
          if (shotPower > 75) {
            ringColor = '#ef4444'; // hot scarlet (maximum smash force)
          } else if (shotPower > 35) {
            ringColor = '#f59e0b'; // golden amber (regular-firm force)
          }
          
          ctx.strokeStyle = ringColor;
          ctx.lineWidth = 5;
          ctx.stroke();

          // Render Floating HUD Text indicator above ball coordinates with shadow
          ctx.save();
          ctx.font = 'bold 9px monospace, Courier New';
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'center';
          ctx.fillText(`PULL: ${shotPower}%`, cueBall.x, cueBall.y - 36);

          ctx.font = 'bold 9px sans-serif';
          ctx.fillStyle = '#fbbf24';
          ctx.fillText('RELEASE TO SHOOT', cueBall.x, cueBall.y - 20);
          ctx.restore();
        } else {
          // Normal elegant guide text overlay near cue ball
          ctx.font = '500 9.5px "Inter", sans-serif';
          ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
          ctx.textAlign = 'center';
          ctx.fillText('إسحب في أي مكان وقـف بالقـوة • SLIDE TO AIM & PULL TO SHOOT', cueBall.x, cueBall.y - 20);
        }
      }
    }

    // 8. Render Placing ghost position in scratch mode
    if (isScratchPlacing) {
      // Draw placing boundary canvas highlights
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.35)';
      ctx.lineWidth = 2;
      ctx.strokeRect(20, 20, 760, 360);

      // ghost cue ball with glowing pulse
      const pulseRatio = (Date.now() % 800) / 800;
      ctx.beginPath();
      ctx.arc(placedPos.x, placedPos.y, BALL_R + pulseRatio * 4, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(239, 68, 68, ${0.45 * (1 - pulseRatio)})`;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(placedPos.x, placedPos.y, BALL_R, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(239, 246, 255, 0.6)';
      ctx.fill();
      ctx.strokeStyle = '#ef4444';
      ctx.stroke();

      // guide boundary text
      ctx.fillStyle = '#ef4444';
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Drag to place cue ball on scratch, click Confirm', placedPos.x, placedPos.y - 18);
    }

    ctx.restore();

    // 9. Frame continuation for smooth reactive elements Redraw Ticks
    animationId = requestAnimationFrame(drawLoop);
  };

  drawLoop();

  return () => {
    cancelAnimationFrame(animationId);
  };
}, [animatedBalls, aimAngle, shotPower, isMyTurn, isAnimating, isScratchPlacing, placedPos, roomState.scratchOccurred, isPulling, spinX, spinY]);

  // Universal coordinates resolver for PC mouse & mobile touches
  const getPointerCoords = (e: any) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    
    let clientXRaw = 0;
    let clientYRaw = 0;
    
    if (e.touches && e.touches.length > 0) {
      clientXRaw = e.touches[0].clientX;
      clientYRaw = e.touches[0].clientY;
    } else if (e.changedTouches && e.changedTouches.length > 0) {
      clientXRaw = e.changedTouches[0].clientX;
      clientYRaw = e.changedTouches[0].clientY;
    } else {
      clientXRaw = e.clientX;
      clientYRaw = e.clientY;
    }

    const x = ((clientXRaw - rect.left) / rect.width) * 800;
    const y = ((clientYRaw - rect.top) / rect.height) * 400;
    return { x, y };
  };

  const handlePointerAction = (e: any, isInitialDown = false) => {
    if (isAnimating) return;
    const coords = getPointerCoords(e);
    if (!coords) return;

    if (isScratchPlacing) {
      setPlacedPos({
        x: Math.max(35, Math.min(coords.x, 765)),
        y: Math.max(35, Math.min(coords.y, 365)),
      });
      return;
    }

    if (isMyTurn && !roomState.scratchOccurred) {
      const cueBall = animatedBalls.find((b) => b.id === 0);
      if (cueBall && !cueBall.isPocketed) {
        if (isInitialDown) {
          // 1. Point the stick alignment vector at the touched coordinates to allow instant click-to-aim
          const dxToCue = coords.x - cueBall.x;
          const dyToCue = coords.y - cueBall.y;
          setAimAngle(Math.atan2(dyToCue, dxToCue));

          // 2. Set the pulling starting coordinate anchor exactly at the point of click
          pullStartPosRef.current = { x: coords.x, y: coords.y };
          setIsPulling(true);
          setShotPower(0);
        } else {
          // Handle drag
          if (isPulling && pullStartPosRef.current) {
            const dx = coords.x - pullStartPosRef.current.x;
            const dy = coords.y - pullStartPosRef.current.y;
            
            const aimDx = Math.cos(aimAngle);
            const aimDy = Math.sin(aimAngle);
            
            // Calculate pullback length opposite to the aim angle vector
            const pullDist = -(dx * aimDx + dy * aimDy);
            
            // 150px of drag space translates to 100% force, providing highly tactile response
            const powerVal = Math.min(100, Math.max(0, Math.round((pullDist / 150) * 100)));
            setShotPower(powerVal);
          }
        }
      }
    }
  };

  // Drag states for PC mouse interaction
  const [isPointerActive, setIsPointerActive] = useState(false);

  const handlePointerDown = (e: any) => {
    if (isAnimating) return;
    setIsPointerActive(true);
    handlePointerAction(e, true);
  };

  const handlePointerMove = (e: any) => {
    if (isAnimating) return;
    if (isPointerActive) {
      handlePointerAction(e, false);
    } else {
      // EFFORTLESS HOVER AIMING: Hovering over the canvas automatically rotates the cue stick to aim at the cursor
      if (isMyTurn && !isScratchPlacing && !roomState.scratchOccurred) {
        const coords = getPointerCoords(e);
        if (coords) {
          const cueBall = animatedBalls.find((b) => b.id === 0);
          if (cueBall && !cueBall.isPocketed) {
            const dx = coords.x - cueBall.x;
            const dy = coords.y - cueBall.y;
            setAimAngle(Math.atan2(dy, dx));
          }
        }
      }
    }
  };

  const triggerShootParticles = (power: number) => {
    const cueBall = animatedBalls.find((b) => b.id === 0);
    if (cueBall && !cueBall.isPocketed) {
      const bAngle = aimAngle + Math.PI; // source angle of cue stick hit
      const hDx = Math.cos(bAngle);
      const hDy = Math.sin(bAngle);
      // Generate chalk powder particles!
      const partCount = Math.min(25, Math.floor(10 + power * 0.25));
      for (let i = 0; i < partCount; i++) {
        const spreadAngle = bAngle + (Math.random() - 0.5) * 1.1;
        const speed = (Math.random() * 2.5 + 0.8) * (power / 100 + 0.5);
        chalkParticlesRef.current.push({
          x: cueBall.x - hDx * 10,
          y: cueBall.y - hDy * 10,
          vx: Math.cos(spreadAngle) * speed,
          vy: Math.sin(spreadAngle) * speed,
          size: Math.random() * 2.0 + 0.6,
          opacity: 0.9,
          color: 'rgba(59, 130, 246, 0.8)' // vibrant cue tip blue chalk powder
        });
      }
      // Elegant physical hit ripple from the cue ball contact point on felt
      feltRipplesRef.current.push({
        x: cueBall.x - hDx * 10,
        y: cueBall.y - hDy * 10,
        radius: 4,
        maxRadius: 28,
        opacity: 0.8,
        color: 'rgba(59, 130, 246, 0.5)'
      });
    }
  };

  const handlePointerUp = () => {
    if (isMyTurn && !isAnimating && isPulling) {
      if (shotPower >= 5) {
        poolAudio.playCueHit(shotPower);
        triggerShootParticles(shotPower);
        onShoot(aimAngle, shotPower, spinX, spinY);
        setSpinX(0);
        setSpinY(0);
      }
    }
    setIsPointerActive(false);
    setIsPulling(false);
  };

  // Global window listeners to capture full canvas drag and pull release securely even outside canvas constraints
  useEffect(() => {
    const handleGlobalMove = (e: PointerEvent) => {
      if (isPointerActive) {
        handlePointerAction(e, false);
      }
    };

    const handleGlobalUp = () => {
      if (isPointerActive) {
        if (isMyTurn && !isAnimating && isPulling) {
          if (shotPower >= 5) {
            poolAudio.playCueHit(shotPower);
            triggerShootParticles(shotPower);
            onShoot(aimAngle, shotPower, spinX, spinY);
            setSpinX(0);
            setSpinY(0);
          }
        }
        setIsPointerActive(false);
        setIsPulling(false);
      }
    };

    if (isPointerActive) {
      window.addEventListener('pointermove', handleGlobalMove);
      window.addEventListener('pointerup', handleGlobalUp);
    }

    return () => {
      window.removeEventListener('pointermove', handleGlobalMove);
      window.removeEventListener('pointerup', handleGlobalUp);
    };
  }, [isPointerActive, isPulling, aimAngle, shotPower, isMyTurn, isAnimating, spinX, spinY, animatedBalls]);

  const handleShootClick = () => {
    if (!isMyTurn || isAnimating) return;
    poolAudio.playCueHit(shotPower);
    triggerShootParticles(shotPower);
    onShoot(aimAngle, shotPower, spinX, spinY);
    setSpinX(0);
    setSpinY(0);
  };

  const adjustAngle = (deg: number) => {
    setAimAngle((prev) => {
      let newAngle = prev + (deg * Math.PI) / 180;
      while (newAngle > Math.PI) newAngle -= Math.PI * 2;
      while (newAngle < -Math.PI) newAngle += Math.PI * 2;
      return newAngle;
    });
  };

  const handleConfirmPlacement = () => {
    onResetCueBall(placedPos.x, placedPos.y);
    setIsScratchPlacing(false);
  };

  return (
    <div ref={containerRef} className="flex flex-col items-center bg-slate-900 border border-slate-700/60 rounded-xl overflow-hidden p-4 shadow-xl">
      {/* Top Banner Status Info */}
      <div className="w-full flex flex-col md:flex-row items-center justify-between border-b border-slate-800 pb-3 mb-4 gap-2">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-emerald-900/40 rounded-lg text-emerald-400">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              Authoritative Anti-Cheat Game Arena
              <span className="text-[10px] uppercase font-mono tracking-wider bg-emerald-500/10 text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-500/20">
                Server Verified
              </span>
            </h3>
            <p className="text-xs text-slate-400 font-mono">
              60fps physics frames running and recorded inside node container
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {roomState.status === 'playing' && (
            <div className={`px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1.5 ${
              isMyTurn 
                ? 'bg-amber-500/10 text-amber-400 border border-amber-500/30' 
                : 'bg-slate-800 text-slate-400'
            }`}>
              <Crosshair className="w-3.5 h-3.5 animate-spin-slow" />
              {isMyTurn ? 'YOUR SHOT!' : 'OPPONENT TURNS'}
            </div>
          )}
          {isAnimating && (
            <div className="px-3 py-1 bg-sky-500/10 text-sky-400 border border-sky-500/30 rounded-full text-xs animate-pulse font-mono">
              ⚡ Simulated server-side paths active
            </div>
          )}
        </div>
      </div>

      {/* Billiard Table Area (Full Width Canvas Center Stage) */}
      <div className="w-full mb-4">
        {/* Play Table Card Chassis */}
        <div className="relative overflow-auto max-w-full border-4 border-amber-900 rounded-lg bg-[#111827] shadow-2xl">
          <canvas
            ref={canvasRef}
            width={800}
            height={400}
            className={`block max-w-full mx-auto ${isScratchPlacing ? 'cursor-move' : 'cursor-crosshair'}`}
            onMouseDown={handlePointerDown}
            onMouseMove={handlePointerMove}
            onMouseUp={handlePointerUp}
            onMouseLeave={handlePointerUp}
            onTouchStart={(e) => {
              if (isMyTurn || isScratchPlacing) {
                e.preventDefault();
                handlePointerDown(e);
              }
            }}
            onTouchMove={(e) => {
              if (isMyTurn || isScratchPlacing) {
                e.preventDefault();
                handlePointerMove(e);
              }
            }}
            onTouchEnd={() => {
              handlePointerUp();
              if (isScratchPlacing) {
                handleConfirmPlacement();
              }
            }}
            onClick={isScratchPlacing ? handleConfirmPlacement : undefined}
            style={{ touchAction: 'none' }}
          />
        </div>
      </div>

      {/* Guideline Realism & Difficulty Settings Bar */}
      <div className="w-full flex flex-col md:flex-row md:items-center justify-between gap-3 bg-slate-900/65 p-3 rounded-lg border border-slate-800/80 shadow-md">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-mono font-bold text-slate-300 flex items-center gap-1.5 uppercase tracking-wide">
            <Sliders className="w-3.5 h-3.5 text-amber-500" />
            صعوبة خطوط التوجيه والواقعية | Guide Line Realism
          </span>
          <span className="text-[10px] text-slate-400 font-medium">
            اضبط مستوى المساعدات التوجيهية وتوقع ارتدادات الكرات لمستوى الإثارة والواقعية المطلوب.
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1 bg-slate-950 p-1 rounded-md border border-slate-800/60 w-full md:w-auto">
          <button
            onClick={() => setDifficulty('hard')}
            className={`px-3 py-1.5 text-[10px] sm:text-xs font-extrabold rounded cursor-pointer leading-tight transition-all duration-150 ${
              difficulty === 'hard'
                ? 'bg-red-600 font-black text-white shadow-[0_0_8px_rgba(239,68,68,0.3)] border border-red-500/20'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            🔥 واقعي ومحترف (Hard)
          </button>
          <button
            onClick={() => setDifficulty('medium')}
            className={`px-3 py-1.5 text-[10px] sm:text-xs font-extrabold rounded cursor-pointer leading-tight transition-all duration-150 ${
              difficulty === 'medium'
                ? 'bg-amber-500 font-black text-slate-950 shadow-[0_0_8px_rgba(245,158,11,0.3)] border border-amber-400/20'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            ⚡ شبه واقعي (Medium)
          </button>
          <button
            onClick={() => setDifficulty('easy')}
            className={`px-3 py-1.5 text-[10px] sm:text-xs font-extrabold rounded cursor-pointer leading-tight transition-all duration-150 ${
              difficulty === 'easy'
                ? 'bg-emerald-600 font-black text-white shadow-[0_0_8px_rgba(16,185,129,0.3)] border border-emerald-500/20'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            🎯 تدريبي وسهل (Easy)
          </button>
        </div>
      </div>

      {/* Embedded Controls (Three-Column Bento Interface: Fine Angle, Spin Reticle, Action Output) */}
      <div className="w-full grid grid-cols-1 md:grid-cols-12 gap-4 items-center bg-slate-950 p-4 rounded-lg border border-slate-800 shadow-xl">
        
        {/* Column 1: Fine Angle Tuning Dial (md:col-span-4) */}
        <div className="md:col-span-4 flex flex-col gap-1.5">
          <label className="text-xs font-mono text-slate-400 flex items-center justify-between">
            <span className="flex items-center gap-1">ANGULAR TUNING | الضبط الدقيق:</span>
            <span className="text-slate-200 font-bold">{(aimAngle * (180 / Math.PI)).toFixed(1)}°</span>
          </label>
          <input
            type="range"
            min="-3.14"
            max="3.14"
            step="0.01"
            value={aimAngle}
            disabled={!isMyTurn || isAnimating || isScratchPlacing}
            onChange={(e) => setAimAngle(parseFloat(e.target.value))}
            className="w-full accent-amber-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer"
          />
          <div className="flex items-center justify-between gap-1.5 mt-0.5">
            <button
              onClick={() => adjustAngle(-1)}
              disabled={!isMyTurn || isAnimating || isScratchPlacing}
              title="Quick Rotate Left 1°"
              className="px-1.5 py-0.5 text-[10px] font-bold font-mono bg-slate-900 border border-slate-800 text-slate-300 rounded hover:bg-slate-800 disabled:opacity-40 transition cursor-pointer"
            >
              -1.0°
            </button>
            <button
              onClick={() => adjustAngle(-0.2)}
              disabled={!isMyTurn || isAnimating || isScratchPlacing}
              title="Micro Adjustment Left 0.2°"
              className="px-1.5 py-0.5 text-[10px] font-bold font-mono bg-slate-900 border border-slate-800 text-amber-500 rounded hover:bg-slate-800 disabled:opacity-40 transition cursor-pointer"
            >
              -0.2°
            </button>
            <span className="text-[9px] text-slate-400 font-bold font-mono uppercase bg-slate-900/60 px-1 py-0.5 rounded border border-slate-800 text-center tracking-tight">
              PRECISION
            </span>
            <button
              onClick={() => adjustAngle(0.2)}
              disabled={!isMyTurn || isAnimating || isScratchPlacing}
              title="Micro Adjustment Right 0.2°"
              className="px-1.5 py-0.5 text-[10px] font-bold font-mono bg-slate-900 border border-slate-800 text-amber-500 rounded hover:bg-slate-800 disabled:opacity-40 transition cursor-pointer"
            >
              +0.2°
            </button>
            <button
              onClick={() => adjustAngle(1)}
              disabled={!isMyTurn || isAnimating || isScratchPlacing}
              title="Quick Rotate Right 1°"
              className="px-1.5 py-0.5 text-[10px] font-bold font-mono bg-slate-900 border border-slate-800 text-slate-300 rounded hover:bg-slate-800 disabled:opacity-40 transition cursor-pointer"
            >
              +1.0°
            </button>
          </div>
        </div>

        {/* Column 2: Visual Cue Ball Spin Controller reticle (md:col-span-4) */}
        <div className="md:col-span-4 flex flex-col items-center justify-center gap-1.5 border-t md:border-t-0 md:border-l md:border-r border-slate-800/80 py-2 md:py-0 md:px-4">
          <label className="text-[10px] font-mono text-slate-400 flex items-center justify-between w-full">
            <span>SPIN / ENGLISH | تحديد الدوران الفني:</span>
            <span className="text-amber-500 font-bold font-mono text-[10px]">
              X:{spinX.toFixed(2)} Y:{spinY.toFixed(2)}
            </span>
          </label>
          
          <div className="flex items-center gap-3 w-full justify-center">
            {/* 3D cue ball sphere container with mouse physics */}
            <div 
              className="relative w-14 h-14 rounded-full bg-linear-to-br from-white via-slate-100 to-slate-300 shadow-[inset_-2px_-2px_6px_rgba(0,0,0,0.35),0_3px_8px_rgba(0,0,0,0.5)] border border-slate-400/30 flex items-center justify-center cursor-crosshair select-none"
              onPointerDown={(e) => {
                if (!isMyTurn || isAnimating) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const handlePointerMoveLocal = (event: PointerEvent | MouseEvent) => {
                  const x = event.clientX - rect.left;
                  const y = event.clientY - rect.top;
                  let dx = (x - 28) / 28; // Normalised -1 to 1 based on 56px size (28px radius)
                  let dy = (y - 28) / 28;
                  const dist = Math.sqrt(dx*dx + dy*dy);
                  if (dist > 1.0) {
                    dx /= dist;
                    dy /= dist;
                  }
                  setSpinX(dx);
                  setSpinY(-dy); // invert Y so top is positive topspin
                };
                handlePointerMoveLocal(e as any);
                
                const handlePointerUpLocal = () => {
                  window.removeEventListener('pointermove', handlePointerMoveLocal as any);
                  window.removeEventListener('pointerup', handlePointerUpLocal);
                };
                window.addEventListener('pointermove', handlePointerMoveLocal as any);
                window.addEventListener('pointerup', handlePointerUpLocal);
              }}
            >
              {/* Crossed guiding axes lines inside cueball */}
              <div className="absolute inset-0 rounded-full border border-dashed border-slate-400/10 pointer-events-none" />
              <div className="absolute h-full w-[0.5px] bg-slate-400/20 pointer-events-none" />
              <div className="absolute w-full h-[0.5px] bg-slate-400/20 pointer-events-none" />
              
              {/* Spin indicator Reticle Red Dot (represent cue tip contact) */}
              <div 
                className="absolute w-2 h-2 bg-red-600 rounded-full border border-white shadow-[0_0_4px_#ef4444] transform -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: `${28 + spinX * 28}px`,
                  top: `${28 - spinY * 28}px`,
                }}
              />
            </div>

            {/* Presets Button grid */}
            <div className="flex flex-col gap-1">
              <button
                onClick={() => { setSpinX(0); setSpinY(1); }}
                disabled={!isMyTurn || isAnimating}
                className="px-1 py-0.5 text-[8px] font-semibold font-mono leading-none bg-slate-900 hover:text-amber-400 border border-slate-800 text-slate-300 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                Top / دفع
              </button>
              <button
                onClick={() => { setSpinX(0); setSpinY(-1); }}
                disabled={!isMyTurn || isAnimating}
                className="px-1 py-0.5 text-[8px] font-semibold font-mono leading-none bg-slate-900 hover:text-amber-400 border border-slate-800 text-slate-300 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                Draw / سحب
              </button>
              <div className="flex gap-1 justify-between">
                <button
                  onClick={() => { setSpinX(-0.8); setSpinY(0); }}
                  disabled={!isMyTurn || isAnimating}
                  title="Left side spin"
                  className="px-1 py-0.5 text-[8px] font-semibold font-mono leading-none bg-slate-900 hover:text-amber-400 border border-slate-800 text-slate-300 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  L / يسار
                </button>
                <button
                  onClick={() => { setSpinX(0); setSpinY(0); }}
                  disabled={!isMyTurn || isAnimating}
                  title="Reset Spin to Center"
                  className="px-1 py-0.5 text-[8px] font-semibold font-mono leading-none bg-amber-500/10 border border-amber-500/40 text-amber-400 rounded hover:bg-amber-500/20 cursor-pointer"
                >
                  0
                </button>
                <button
                  onClick={() => { setSpinX(0.8); setSpinY(0); }}
                  disabled={!isMyTurn || isAnimating}
                  title="Right side spin"
                  className="px-1 py-0.5 text-[8px] font-semibold font-mono leading-none bg-slate-900 hover:text-amber-400 border border-slate-800 text-slate-300 rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  R / يمين
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Column 3: Professional Power Level Presets & Fire System (md:col-span-4) */}
        <div className="md:col-span-4 flex flex-col gap-2 justify-center h-full">
          {isScratchPlacing ? (
            <button
              onClick={handleConfirmPlacement}
              className="w-full py-2.5 px-4 bg-red-600 hover:bg-red-700 text-white font-bold font-mono rounded-lg transition-all focus:ring-2 focus:ring-red-400 shadow-lg text-xs flex items-center justify-center gap-1.5 animate-pulse cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" /> CONFIRM CUE PLACEMENT | تأكيد مكان الكرة
            </button>
          ) : (
            <div className="flex flex-col gap-2">
              {isMyTurn && !isAnimating && roomState.status === 'playing' ? (
                <>
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-semibold font-mono text-slate-400 uppercase tracking-wider flex items-center gap-1">
                      <Zap className="w-3 h-3 text-amber-400 animate-bounce" /> Q-Power Presets / القوة الشهيرة:
                    </label>
                    <span className="text-[11px] font-bold text-amber-400 font-mono">
                      {shotPower}%
                    </span>
                  </div>

                  {/* Power Slider */}
                  <input
                    type="range"
                    min="5"
                    max="100"
                    step="1"
                    value={shotPower}
                    disabled={isAnimating}
                    onChange={(e) => setShotPower(parseInt(e.target.value))}
                    className="w-full accent-amber-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer transition-all"
                  />

                  {/* Quick Levels row */}
                  <div className="grid grid-cols-4 gap-1">
                    <button
                      onClick={() => setShotPower(25)}
                      title="Soft positional shot"
                      className={`py-1 text-[9px] font-extrabold rounded select-none cursor-pointer transition duration-150 ${
                        shotPower === 25
                          ? 'bg-amber-500 text-slate-950 font-bold shadow-[0_0_8px_rgba(245,158,11,0.4)]'
                          : 'bg-slate-900 border border-slate-800/80 text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      ٢٥٪ ناعم
                    </button>
                    <button
                      onClick={() => setShotPower(50)}
                      title="Medium precise shot"
                      className={`py-1 text-[9px] font-extrabold rounded select-none cursor-pointer transition duration-150 ${
                        shotPower === 50
                          ? 'bg-amber-500 text-slate-950 font-bold shadow-[0_0_8px_rgba(245,158,11,0.4)]'
                          : 'bg-slate-900 border border-slate-800/80 text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      ٥٠٪ دقيق
                    </button>
                    <button
                      onClick={() => setShotPower(75)}
                      title="Strong power pocketing"
                      className={`py-1 text-[9px] font-extrabold rounded select-none cursor-pointer transition duration-150 ${
                        shotPower === 75
                          ? 'bg-amber-500 text-slate-950 font-bold shadow-[0_0_8px_rgba(245,158,11,0.4)]'
                          : 'bg-slate-900 border border-slate-800/80 text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      ٧٥٪ قوي
                    </button>
                    <button
                      onClick={() => setShotPower(100)}
                      title="Maximum speed break"
                      className={`py-1 text-[9px] font-extrabold rounded select-none cursor-pointer transition duration-150 ${
                        shotPower === 100
                          ? 'bg-amber-500 text-slate-950 font-bold shadow-[0_0_8px_rgba(245,158,11,0.4)]'
                          : 'bg-slate-900 border border-slate-800/80 text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      ١٠٠٪ كسر
                    </button>
                  </div>

                  {/* Shoot trigger button */}
                  <button
                    onClick={handleShootClick}
                    className="w-full py-2 px-4 bg-amber-500 hover:bg-amber-600 text-slate-950 font-black rounded-md transition-all font-mono shadow-md text-xs flex items-center justify-center gap-1.5 cursor-pointer hover:scale-[1.02]"
                  >
                    <Zap className="w-4 h-4 fill-current" /> اضرب الآن | FIRE SHOT [Space]
                  </button>
                </>
              ) : (
                <button
                  disabled={true}
                  className={`w-full py-3 px-4 rounded-lg font-bold font-mono tracking-wide text-xs transition-all flex items-center justify-center gap-2 shadow-lg ${
                    isAnimating
                      ? 'bg-slate-950 text-slate-400 border border-slate-850'
                      : 'bg-slate-900 text-slate-600 border border-slate-805'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  {isAnimating
                    ? 'BALLS IN MOTION / الكرات تتحرك...'
                    : roomState.status !== 'playing'
                    ? 'WAITING ON MATCH / بانتظار الخصم...'
                    : 'WAITING TURNS / دور الخصم الان...'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
