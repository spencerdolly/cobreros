/* =============================================
   Voice Input — Web Speech API wrapper
   ============================================= */

const VoiceInput = {
    recognition: null,
    isRecording: false,
    isSupported: !!(window.SpeechRecognition || window.webkitSpeechRecognition),

    createButton(textareaEl) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'voice-btn';
        btn.title = this.isSupported ? 'Voice input' : 'Voice input not supported';
        btn.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm-1-9c0-.55.45-1 1-1s1 .45 1 1v6c0 .55-.45 1-1 1s-1-.45-1-1V5zm6 6c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>`;

        if (!this.isSupported) {
            btn.disabled = true;
            btn.style.opacity = '0.3';
            return btn;
        }

        if (!navigator.onLine) {
            btn.disabled = true;
            btn.title = 'Voice requires internet connection';
            btn.style.opacity = '0.3';
        }

        window.addEventListener('online', () => {
            btn.disabled = false;
            btn.style.opacity = '1';
            btn.title = 'Voice input';
        });
        window.addEventListener('offline', () => {
            btn.disabled = true;
            btn.title = 'Voice requires internet connection';
            btn.style.opacity = '0.3';
        });

        btn.addEventListener('click', () => {
            if (this.isRecording) {
                this.stop();
            } else {
                this.start(textareaEl, btn);
            }
        });

        return btn;
    },

    start(textareaEl, btn) {
        if (!this.isSupported) return;

        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        this.recognition = new SpeechRecognition();
        this.recognition.continuous = true;
        this.recognition.interimResults = true;
        this.recognition.lang = 'en-US';

        let finalTranscript = textareaEl.value;

        this.recognition.onresult = (event) => {
            let interim = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
                if (event.results[i].isFinal) {
                    finalTranscript += event.results[i][0].transcript + ' ';
                } else {
                    interim += event.results[i][0].transcript;
                }
            }
            textareaEl.value = finalTranscript + interim;
        };

        this.recognition.onerror = () => {
            this.stop();
            btn.classList.remove('recording');
        };

        this.recognition.onend = () => {
            this.isRecording = false;
            btn.classList.remove('recording');
            textareaEl.value = finalTranscript.trim();
        };

        this.recognition.start();
        this.isRecording = true;
        btn.classList.add('recording');
    },

    stop() {
        if (this.recognition) {
            this.recognition.stop();
            this.recognition = null;
        }
        this.isRecording = false;
    }
};
