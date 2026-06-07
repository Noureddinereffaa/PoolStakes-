import React, { useEffect, useState, useRef } from 'react';
import { RoomState, Ball, MatchHistory as MatchType } from './types';
import PoolTable from './components/PoolTable';
import BettingDashboard from './components/BettingDashboard';
import MatchHistory from './components/MatchHistory';
import { 
  Trophy, 
  MessageSquare, 
  Send, 
  ExternalLink, 
  Tv, 
  ShieldAlert, 
  AlertCircle,
  TrendingDown,
  Info
} from 'lucide-react';

export default function App() {
  const [currentUser, setCurrentUser] = useState('mohawkbigger');
  const [stake, setStake] = useState(10);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [physicsFrames, setPhysicsFrames] = useState<any[] | null>(null);
  
  // Real-time API & Database state variables
  const [apiLogs, setApiLogs] = useState<any[]>([]);
  const [laravelUsers, setLaravelUsers] = useState<any[]>([]);
  const [matchHistory, setMatchHistory] = useState<MatchType[]>([]);
  
  // Client state UI
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [chatMessage, setChatMessage] = useState('');
  const [roomId, setRoomId] = useState('Championship_Lounge');

  const wsRef = useRef<WebSocket | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  // Initial DB fetches & periodic sync checks
  const fetchLaravelUsers = async () => {
    try {
      const res = await fetch('/api/laravel/users');
      if (res.ok) {
        const data = await res.json();
        setLaravelUsers(data.users);
      }
    } catch (e) {
      console.error('Failed to retrieve Laravel platform users:', e);
    }
  };

  const fetchApiLogs = async () => {
    try {
      const res = await fetch('/api/laravel/logs');
      if (res.ok) {
        const data = await res.json();
        setApiLogs(data.logs);
      }
    } catch (e) {
      console.error('Failed to retrieve API audit logs:', e);
    }
  };

  useEffect(() => {
    fetchLaravelUsers();
    fetchApiLogs();
    
    // Auto-connect to a default room on initial load
    handleJoinRoom(roomId, currentUser, stake);

    return () => {
      if (wsRef.current) {
        wsRef.current.close();
      }
    };
  }, []);

  // Scroll chat terminal whenever room log changes
  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
    
    // If the room changes to gameover state, extract matches or fetch ledger
    if (roomState?.status === 'gameover') {
      fetchLaravelUsers();
      // append history locally
      const winnerName = roomState.players.find(p => p.id === roomState.winnerId)?.username || 'Winner';
      const loserName = roomState.players.find(p => p.id !== roomState.winnerId)?.username || 'Loser';
      
      const newMatch: MatchType = {
        id: `match-${Date.now()}`,
        roomName: roomState.name,
        winnerName,
        loserName,
        stake: roomState.stake,
        prizeAmount: roomState.stake * 2 * 0.95,
        commission: roomState.stake * 2 * 0.05,
        timestamp: new Date().toLocaleTimeString(),
        pocketsByWinner: roomState.balls.filter(b => b.id !== 0 && b.isPocketed).length
      };

      setMatchHistory(prev => {
        // limit dupes
        if (prev.some(m => m.roomName === roomState.name && m.winnerName === winnerName)) return prev;
        return [newMatch, ...prev];
      });
    }
  }, [roomState?.log]);

  // Connect & Join WebSocket lobby
  const handleJoinRoom = (targetRoomId: string, username: string, currentStake: number, autoJoinAI: boolean | 'easy' | 'medium' | 'hard' = false) => {
    setRoomId(targetRoomId);
    
    if (wsRef.current) {
      wsRef.current.close();
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // Matches the active window location with Express + WS support
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'join',
        roomId: targetRoomId,
        username,
        stake: currentStake
      }));
      
      if (autoJoinAI) {
        const difficulty = typeof autoJoinAI === 'string' ? autoJoinAI : 'medium';
        ws.send(JSON.stringify({
          type: 'set_ai_opponent',
          difficulty
        }));
      }
      
      setErrorBanner(null);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        
        switch (msg.type) {
          case 'sync_state':
            setRoomState(msg.state);
            fetchLaravelUsers();
            break;
          case 'physics_frames':
            setPhysicsFrames(msg.frames);
            break;
          case 'laravel_api_log':
            setApiLogs(prev => [msg, ...prev]);
            break;
          case 'error':
            setErrorBanner(msg.message);
            // Auto hide error after 4 seconds
            setTimeout(() => setErrorBanner(null), 4000);
            break;
        }
      } catch (err) {
        console.error('Error decoding client websocket msg:', err);
      }
    };

    ws.onerror = () => {
      setErrorBanner('Websocket Error: Cannot link real-time network.');
    };
  };

  // Submit authoritative angular shot to server with spin values
  const handleShoot = (angle: number, power: number, spinX?: number, spinY?: number) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'shoot',
        angle,
        power,
        spinX: spinX || 0,
        spinY: spinY || 0
      }));
    }
  };

  // Safe placement of cue ball on table
  const handleResetCueBall = (x: number, y: number) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'reset_cue_ball',
        x,
        y
      }));
    }
  };

  // Request bot creation in active room
  const handleJoinAI = (difficulty: 'easy' | 'medium' | 'hard' = 'medium') => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'set_ai_opponent',
        difficulty
      }));
    }
  };

  // Send message to the lobby chat box
  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatMessage.trim()) return;

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'chat',
        message: chatMessage
      }));
      setChatMessage('');
    }
  };

  // Manual configuration balance override in UI client
  const handleModifyBalance = async (userId: string, amount: number) => {
    try {
      const res = await fetch('/api/laravel/users/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, amount })
      });
      if (res.ok) {
        fetchLaravelUsers();
        // push manual override to api logger
        setApiLogs(prev => [
          {
            id: `log-${Date.now()}`,
            apiName: 'MANUAL BALANCE ADJUSTMENT',
            payload: { userId, amountAdded: amount },
            response: { success: true, message: 'Balance credited directly' },
            timestamp: new Date().toISOString()
          },
          ...prev
        ]);
      }
    } catch (e) {
      console.error('Could not modify balance:', e);
    }
  };

  // Get active local seat profile matching username
  const myPlayerObj = roomState?.players.find(p => p.username === currentUser);
  const isMyTurn = !!(roomState && roomState.status === 'playing' && myPlayerObj && roomState.currentTurn === myPlayerObj.id);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col antialiased">
      
      {/* Premium Vegas Billiards Header */}
      <header className="border-b border-slate-900 bg-slate-900/60 backdrop-blur px-6 py-4 flex items-center justify-between sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-amber-500 to-yellow-400 flex items-center justify-center font-extrabold text-slate-950 shadow-md">
            VIII
          </div>
          <div>
            <h1 className="text-md sm:text-lg font-bold tracking-tight text-slate-100 flex items-center gap-2">
              Championship Multiplayer 8-Ball Pool
            </h1>
            <p className="text-[10px] sm:text-xs text-amber-500 font-mono flex items-center gap-1.5 uppercase tracking-wide">
              <span>● LAS VEGAS SECURE LOUNGE</span>
              <span className="text-slate-600">•</span>
              <span className="text-slate-400">AUTHORITATIVE REAL-TIME ENGINE</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <a 
            href={window.location.href} 
            target="_blank" 
            rel="noopener noreferrer"
            className="hidden sm:flex text-slate-400 hover:text-slate-200 hover:bg-slate-800 border border-slate-800 rounded-lg p-2 text-xs font-semibold items-center gap-1.5 transition-all"
          >
            Open in New Tab <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </header>

      {/* Main Layout Platform */}
      <main className="flex-1 w-full max-w-7xl mx-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Error Notification Alert Banner */}
        {errorBanner && (
          <div className="lg:col-span-12 bg-red-950/40 border border-red-500/20 text-red-300 p-3.5 rounded-xl text-xs font-mono flex items-center gap-2 animate-bounce">
            <AlertCircle className="w-4 h-4 text-red-400" />
            <span>{errorBanner}</span>
          </div>
        )}

        {/* Informative Help Guide Banner */}
        <div className="lg:col-span-12 bg-slate-900/40 border border-slate-800 p-3 px-4 rounded-xl text-xs text-slate-300 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="leading-normal font-sans">
            <strong>Platform Demonstration Guide:</strong> Play with an AI opponent instantly by selecting <span className="text-amber-400 font-bold">\"SPARK MATCH WITH AUTHORITATIVE AI BOT\"</span> on the panel, or test real user action by opening a second tab. Watch the live transactional logs during the match start (escrow lock) and end (site commission payouts)!
          </div>
        </div>

        {/* LEFT COLUMN: The Pool Canvas Arena + Live Log */}
        <div className="lg:col-span-8 flex flex-col gap-6">
          {roomState ? (
            <PoolTable 
              roomState={roomState}
              onShoot={handleShoot}
              onResetCueBall={handleResetCueBall}
              myPlayerId={myPlayerObj?.id || ''}
              isMyTurn={isMyTurn}
              physicsFrames={physicsFrames}
              onClearFrames={() => setPhysicsFrames(null)}
            />
          ) : (
            <div className="h-[432px] bg-slate-900 border border-slate-800 rounded-xl flex items-center justify-center animate-pulse">
              <span className="text-xs font-mono text-slate-500">Retrieving pool arena physics credentials...</span>
            </div>
          )}

          {/* Chat & Event Logs Scroll Board Container */}
          <div className="bg-slate-900 border border-slate-700/60 rounded-xl overflow-hidden shadow-xl flex flex-col h-[300px]">
            <div className="border-b border-slate-800 bg-slate-950/60 p-3.5 px-4 flex justify-between items-center">
              <h3 className="text-xs font-bold font-mono tracking-wider text-slate-300 flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-amber-400" /> ARENA LIVE ENGINE & LOBBY LOGS
              </h3>
              <span className="text-[10px] font-mono text-slate-500">ID: {roomId}</span>
            </div>

            {/* List */}
            <div ref={chatScrollRef} className="flex-1 p-4 overflow-auto font-mono text-xs flex flex-col gap-2.5">
              {roomState?.log.map((logStr, i) => {
                const isChat = logStr.startsWith('[Chat]');
                return (
                  <div 
                    key={i} 
                    className={`p-2 rounded border leading-relaxed ${
                      isChat 
                        ? 'bg-slate-950/40 border-slate-900 text-slate-200' 
                        : logStr.includes('🏆') || logStr.includes('💰')
                        ? 'bg-emerald-950/20 border-emerald-500/20 text-emerald-300 font-semibold'
                        : logStr.includes('⚠️') || logStr.includes('SCRATCH')
                        ? 'bg-red-950/25 border-red-500/10 text-red-300'
                        : 'bg-slate-950/15 border-transparent text-slate-400'
                    }`}
                  >
                    {logStr}
                  </div>
                );
              })}
            </div>

            {/* Chat message input form */}
            <form onSubmit={handleSendChat} className="border-t border-slate-800 p-2 bg-slate-950 flex gap-2">
              <input
                type="text"
                placeholder="Send trash-talk or match comments..."
                value={chatMessage}
                onChange={(e) => setChatMessage(e.target.value)}
                className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500 font-mono"
              />
              <button
                type="submit"
                className="bg-amber-500 text-slate-950 p-2 px-3.5 rounded-lg font-bold text-xs hover:bg-amber-400 flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Send className="w-3 h-3" /> Chat
              </button>
            </form>
          </div>
        </div>

        {/* RIGHT COLUMN: Real-Time Betting platform controls, wallets, Laravel DB logs */}
        <div className="lg:col-span-4 flex flex-col gap-6">
          <BettingDashboard 
            roomState={roomState}
            currentUser={currentUser}
            onSetUser={(u) => {
              setCurrentUser(u);
              handleJoinRoom(roomId, u, stake);
            }}
            stake={stake}
            onSetStake={(s) => {
              setStake(s);
              handleJoinRoom(roomId, currentUser, s);
            }}
            onJoinRoom={(id, autoJoinAI) => handleJoinRoom(id, currentUser, stake, autoJoinAI)}
            onJoinAI={handleJoinAI}
            apiLogs={apiLogs}
            laravelUsers={laravelUsers}
            onRefreshUsers={fetchLaravelUsers}
            onModifyBalance={handleModifyBalance}
          />

          <MatchHistory history={matchHistory} />
        </div>

      </main>

      {/* Outer subtle branding */}
      <footer className="mt-auto border-t border-slate-900 p-4 text-center text-slate-600 text-[10px] sm:text-xs font-mono">
        <span>Google AI Studio Build Client • Authored standard Billiard Room Model 2026</span>
      </footer>

    </div>
  );
}
