import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, streamChat, ApiError } from '../api.js';
import Icon from '../components/Icons.jsx';

const MODE_NOTE =
  'NexusPro records your speech, transcribes it with Groq Whisper, answers with the language model and speaks the reply with Groq PlayAI text-to-speech. Hands-free mode re-opens the microphone after each spoken reply.';

function pickMimeType() {
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return options.find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) || '';
}

export default function VoiceView({ providers, user, usage, onUsage, onRefreshUsage, onToast, onSettings }) {
  const [voices, setVoices] = useState([]);
  const [voiceId, setVoiceId] = useState(user?.settings?.voice || '');
  const [available, setAvailable] = useState({ tts: false, stt: false });
  const [messages, setMessages] = useState([]);
  const [conversationId, setConversationId] = useState(null);
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMuted] = useState(Boolean(user?.settings?.mutedVoice));
  const [handsFree, setHandsFree] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('Tap the microphone and start talking.');
  const [recordingSeconds, setRecordingSeconds] = useState(0);

  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const streamRef = useRef(null);
  const audioRef = useRef(null);
  const timerRef = useRef(null);
  const handsFreeRef = useRef(false);

  useEffect(() => {
    handsFreeRef.current = handsFree;
  }, [handsFree]);

  useEffect(() => {
    api
      .voices()
      .then((data) => {
        setVoices(data.voices || []);
        setAvailable({ tts: data.ttsAvailable, stt: data.sttAvailable });
        if (!voiceId) setVoiceId(data.defaultVoice || data.voices?.[0]?.id || '');
      })
      .catch((err) => setError(err));
    return () => {
      stopEverything();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function stopEverything() {
    clearInterval(timerRef.current);
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        /* already stopped */
      }
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  }

  const speak = useCallback(
    async (text) => {
      if (!text || muted) return;
      setSpeaking(true);
      setStatus('Speaking…');
      try {
        const data = await api.speak(text, voiceId || undefined);
        await new Promise((resolve, reject) => {
          const audio = new Audio(data.audio);
          audioRef.current = audio;
          audio.onended = resolve;
          audio.onerror = () => reject(new Error('Audio playback failed.'));
          audio.play().catch(reject);
        });
      } catch (err) {
        if (window.speechSynthesis) {
          const utterance = new SpeechSynthesisUtterance(text.slice(0, 800));
          window.speechSynthesis.speak(utterance);
          setError(
            new ApiError('Groq text-to-speech was unavailable, so the reply was read with the browser voice.', {
              hint: err?.hint || '',
            }),
          );
        } else {
          setError(err instanceof ApiError ? err : new ApiError(err.message || 'Could not play the reply.'));
        }
      } finally {
        setSpeaking(false);
        audioRef.current = null;
      }
    },
    [muted, voiceId],
  );

  const ask = useCallback(
    async (spokenText) => {
      const text = spokenText.trim();
      if (!text) {
        setStatus('I did not catch that. Try again.');
        return;
      }
      setThinking(true);
      setError(null);
      setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', content: text }]);
      let answer = '';
      try {
        let id = conversationId;
        if (!id) {
          const created = await api.createConversation({ mode: 'voice', title: text.slice(0, 60) });
          id = created.conversation.id;
          setConversationId(id);
        }
        await streamChat(
          { conversationId: id, message: text, mode: 'voice' },
          {
            onEvent: (event) => {
              if (event.type === 'delta') {
                answer += event.text || '';
                setMessages((prev) => {
                  const last = prev[prev.length - 1];
                  if (last?.role === 'assistant' && last.streaming) {
                    return [...prev.slice(0, -1), { ...last, content: answer }];
                  }
                  return [...prev, { id: 'a-stream', role: 'assistant', content: answer, streaming: true }];
                });
              } else if (event.type === 'done') {
                setMessages((prev) => [
                  ...prev.filter((m) => !m.streaming),
                  { id: event.message.id, role: 'assistant', content: event.message.content },
                ]);
                if (event.usage) onUsage?.(event.usage);
              } else if (event.type === 'error') {
                setError(new ApiError(event.error?.message || 'The assistant could not answer.', event.error || {}));
              }
            },
          },
        );
      } catch (err) {
        setError(err instanceof ApiError ? err : new ApiError(err.message || 'Voice request failed.'));
      } finally {
        setThinking(false);
        if (answer) await speak(answer);
        setStatus(handsFreeRef.current ? 'Listening again…' : 'Tap the microphone to keep talking.');
        if (handsFreeRef.current) startListening(true);
      }
    },
    [conversationId, speak, onUsage],
  );

  const startListening = useCallback(
    async (auto = false) => {
      if (listening || thinking) return;
      setError(null);
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        setError(new ApiError('This browser cannot record audio. Try Chrome, Edge or Safari over HTTPS.'));
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = stream;
        const mimeType = pickMimeType();
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        chunksRef.current = [];
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) chunksRef.current.push(event.data);
        };
        recorder.onstop = async () => {
          clearInterval(timerRef.current);
          setListening(false);
          setRecordingSeconds(0);
          stream.getTracks().forEach((track) => track.stop());
          streamRef.current = null;
          const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
          if (blob.size < 1200) {
            setStatus(auto ? 'Listening again…' : 'Tap the microphone and start talking.');
            if (handsFreeRef.current) setTimeout(() => startListening(true), 400);
            return;
          }
          setStatus('Transcribing your speech…');
          try {
            const dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(new Error('Recording could not be read.'));
              reader.readAsDataURL(blob);
            });
            const result = await api.transcribe(dataUrl);
            if (!result.text?.trim()) {
              setStatus('That recording was silent. Try again.');
              return;
            }
            await ask(result.text);
          } catch (err) {
            setError(err instanceof ApiError ? err : new ApiError(err.message || 'Transcription failed.'));
            setStatus('Transcription failed. Tap the microphone to retry.');
          }
        };
        recorder.start();
        recorderRef.current = recorder;
        setListening(true);
        setStatus('Listening… speak now, then tap stop.');
        setRecordingSeconds(0);
        timerRef.current = setInterval(() => {
          setRecordingSeconds((seconds) => {
            if (seconds >= 59) {
              if (recorder.state === 'recording') recorder.stop();
              return 0;
            }
            return seconds + 1;
          });
        }, 1000);
      } catch (err) {
        setError(
          new ApiError(
            err?.name === 'NotAllowedError'
              ? 'Microphone access was blocked. Allow the microphone for this site and try again.'
              : 'The microphone could not be opened.',
          ),
        );
      }
    },
    [listening, thinking, ask],
  );

  function stopListening() {
    if (recorderRef.current && recorderRef.current.state === 'recording') recorderRef.current.stop();
  }

  function stopSpeaking() {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    setSpeaking(false);
  }

  async function resetSession() {
    stopEverything();
    setMessages([]);
    setConversationId(null);
    setStatus('Tap the microphone and start talking.');
    onRefreshUsage?.();
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Voice assistant</h2>
          <p>Talk to NexusPro and hear the answer. {MODE_NOTE}</p>
        </div>
        <button type="button" className="btn ghost" onClick={resetSession}>
          New voice session
        </button>
      </div>

      {!available.stt && (
        <div className="notice bad">
          Speech services are unavailable because the Groq key is missing. Add <code>GROQ_API_KEY</code> to enable
          server-side transcription and natural speech.
        </div>
      )}
      {error && (
        <div className="notice bad">
          {error.message}
          {error.hint ? ` ${error.hint}` : ''}
        </div>
      )}

      <div className="voice-stage card">
        <div className={`voice-orb ${listening ? 'listening' : ''} ${speaking ? 'speaking' : ''}`}>
          <Icon name="mic" size={34} />
        </div>
        <p className="voice-status">{status}</p>
        {listening && <p className="muted small">Recording {recordingSeconds}s · up to 60 seconds per turn</p>}

        <div className="voice-controls">
          <button
            type="button"
            className={`btn ${listening ? 'danger' : 'primary'}`}
            onClick={listening ? stopListening : () => startListening(false)}
            disabled={thinking}
          >
            <Icon name={listening ? 'stop' : 'mic'} size={15} /> {listening ? 'Stop & send' : 'Start talking'}
          </button>
          <button type="button" className="btn ghost" onClick={stopSpeaking} disabled={!speaking}>
            Stop voice
          </button>
          <button
            type="button"
            className={`toggle ${muted ? 'on' : ''}`}
            onClick={() => {
              setMuted((value) => !value);
              if (!muted) stopSpeaking();
              onSettings?.({ settings: { mutedVoice: !muted } }).catch(() => {});
            }}
          >
            {muted ? 'Muted' : 'Voice replies on'}
          </button>
          <button type="button" className={`toggle ${handsFree ? 'on' : ''}`} onClick={() => setHandsFree((v) => !v)}>
            Hands-free
          </button>
        </div>

        <div className="voice-voice-select">
          <label className="field inline">
            <span>Voice</span>
            <select
              value={voiceId}
              onChange={(event) => {
                setVoiceId(event.target.value);
                onSettings?.({ settings: { voice: event.target.value } }).catch(() => {});
              }}
            >
              {voices.length === 0 && <option value="">Default voice</option>}
              {voices.map((voice) => (
                <option key={voice.id} value={voice.id}>
                  {voice.label}
                </option>
              ))}
            </select>
          </label>
          {usage && <span className="muted small">{usage.messages.remaining} text turns left today</span>}
        </div>
      </div>

      <div className="card">
        <h3>Voice session transcript</h3>
        {messages.length === 0 && <p className="muted">Your spoken questions and the answers will appear here and in your chat history.</p>}
        <div className="voice-log">
          {messages.map((message) => (
            <div key={message.id} className={`voice-line ${message.role}`}>
              <strong>{message.role === 'user' ? 'You' : 'NexusPro'}</strong>
              <p>{message.content}</p>
              {message.role === 'assistant' && !message.streaming && (
                <button type="button" className="btn ghost tiny" onClick={() => speak(message.content)}>
                  Play again
                </button>
              )}
            </div>
          ))}
          {thinking && <p className="muted">NexusPro is thinking…</p>}
        </div>
      </div>
    </div>
  );
}
