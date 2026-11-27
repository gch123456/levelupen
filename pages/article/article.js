// 文章详情：逐句展示 + 播放高亮跟随 + 点句跟读 + 常用表达 + 点词查义。
const { cloud, getDefaultModel } = require('../../utils/cloud');

Page({
    data: {
        id: null,
        viewState: 'loading',
        article: null,
        sentences: [],
        sentenceTimes: [],
        expressions: [],
        showTranslation: false,
        wordPopup: null,
        savingWord: false,
        playing: false,
        activeSentence: -1,
        sentencePopup: null,
    },

    onLoad(options) {
        this.setData({ id: Number(options.id) });
        this.recordings = {};
        this.playMode = '';
        this.stopAt = null;
        this.recorder = null;
        this.loadArticle();
    },

    onUnload() {
        this.destroyAudio();
    },

    onHide() {
        if (this.data.playing && this.audio) {
            this.audio.pause();
            this.setData({ playing: false, activeSentence: -1 });
        }
    },

    // ---- 音频 ----
    destroyAudio() {
        if (this.audio) {
            this.audio.destroy();
            this.audio = null;
        }
    },

    ensureAudio() {
        const article = this.data.article;
        if (!article || !article.audio) {
            return null;
        }
        if (!this.audio) {
            this.audio = wx.createInnerAudioContext();
            this.audio.src = '/' + article.audio;
            this.audio.onTimeUpdate((res) => this.onAudioTick(res.currentTime));
            this.audio.onEnded(() => this.resetPlayState());
            this.audio.onError(() => {
                this.resetPlayState();
                wx.showToast({ title: '音频播放失败', icon: 'none' });
            });
        }
        return this.audio;
    },

    resetPlayState() {
        this.stopAt = null;
        this.playMode = '';
        this.setData({ playing: false, activeSentence: -1 });
    },

    // 播放进度 -> 当前句高亮；句播模式到句尾自动停。
    onAudioTick(currentTime) {
        const times = this.data.sentenceTimes;
        let active = -1;
        for (let i = 0; i < times.length; i++) {
            if (times[i] <= currentTime) {
                active = i;
            }
        }
        if (active !== this.data.activeSentence) {
            this.setData({ activeSentence: active });
        }
        if (this.stopAt !== null && currentTime >= this.stopAt) {
            this.stopAt = null;
            this.playMode = '';
            this.audio.pause();
            this.setData({ playing: false, activeSentence: -1 });
        }
    },

    toggleAudio() {
        const audio = this.ensureAudio();
        if (!audio) {
            wx.showToast({ title: '这篇文章暂无音频', icon: 'none' });
            return;
        }
        if (this.data.playing) {
            this.playMode = '';
            audio.pause();
            this.setData({ playing: false, activeSentence: -1 });
            return;
        }
        this.playMode = 'full';
        this.stopAt = null;
        audio.play();
        this.setData({ playing: true });
    },

    // 点句子：播放该句（seek 到句首，到句尾自动停）。
    playSentence(index) {
        const audio = this.ensureAudio();
        if (!audio) {
            wx.showToast({ title: '这篇文章暂无音频', icon: 'none' });
            return;
        }
        const times = this.data.sentenceTimes;
        if (!times || times[index] === undefined) {
            return;
        }
        const popup = this.data.sentencePopup;
        if (popup && popup.recording && this.recorder) {
            this.recorder.stop();
        }
        this.playMode = 'sentence';
        this.stopAt = times[index + 1] !== undefined ? times[index + 1] : null;
        audio.seek(times[index]);
        audio.play();
        this.setData({ playing: true, activeSentence: index });
    },

    // ---- 跟读录音 ----
    // 懒创建：仅在使用跟读时初始化，且当前环境不支持录音时优雅降级。
    ensureRecorder() {
        if (!wx.getRecorderManager) {
            return null;
        }
        if (!this.recorder) {
            this.recorder = wx.getRecorderManager();
            this.recorder.onStop((res) => {
                if (this.recordIndex !== null && this.recordIndex !== undefined) {
                    this.recordings[this.recordIndex] = res.tempFilePath;
                    this.setData({
                        recording: false,
                        'sentencePopup.recording': false,
                        'sentencePopup.hasRecording': true,
                    });
                    this.recordIndex = null;
                }
            });
            this.recorder.onError(() => {
                this.setData({ recording: false });
                if (this.data.sentencePopup) {
                    this.setData({ 'sentencePopup.recording': false });
                }
                wx.showToast({ title: '录音失败，请检查麦克风权限', icon: 'none' });
            });
        }
        return this.recorder;
    },

    toggleRecord() {
        const popup = this.data.sentencePopup;
        if (!popup) {
            return;
        }
        const recorder = this.ensureRecorder();
        if (!recorder) {
            wx.showToast({ title: '当前环境不支持录音，请在微信中体验跟读', icon: 'none' });
            return;
        }
        if (popup.recording) {
            recorder.stop();
            return;
        }
        if (this.data.playing && this.audio) {
            this.audio.pause();
            this.setData({ playing: false, activeSentence: -1 });
        }
        this.recordIndex = popup.index;
        this.setData({ recording: true, 'sentencePopup.recording': true });
        recorder.start({
            duration: 20000,
            format: 'mp3',
        });
    },

    playMyRecording() {
        const popup = this.data.sentencePopup;
        if (!popup) {
            return;
        }
        const path = this.recordings[popup.index];
        if (!path) {
            return;
        }
        if (this.data.playing && this.audio) {
            this.audio.pause();
            this.setData({ playing: false });
        }
        this.destroyAudio();
        const player = wx.createInnerAudioContext();
        player.src = path;
        player.play();
    },

    // ---- 数据加载 ----
    async loadArticle() {
        this.setData({ viewState: 'loading' });
        const result = await cloud.database
            .from('articles')
            .select('id, topic, level, title, title_cn, content, translation, word_count, audio, sentence_times, key_expressions, created_at')
            .eq('id', this.data.id)
            .maybeSingle();
        if (result.error || !result.data) {
            this.setData({ viewState: 'error' });
            return;
        }
        const data = result.data;
        let sentenceTimes = [];
        let expressions = [];
        try {
            sentenceTimes = data.sentence_times ? JSON.parse(data.sentence_times) : [];
        } catch (e) {
            sentenceTimes = [];
        }
        try {
            expressions = data.key_expressions ? JSON.parse(data.key_expressions) : [];
        } catch (e) {
            expressions = [];
        }
        this.setData({
            viewState: 'ready',
            article: data,
            sentenceTimes: sentenceTimes,
            expressions: expressions,
            sentences: this.buildSentences(data.content),
        });
    },

    // 按句分组：切分方式与音频生成脚本一致（/[^.!?]+[.!?]+/）。
    buildSentences(content) {
        const raw = String(content || '');
        const matches = raw.match(/[^.!?]+[.!?]+/g) || [];
        const sentences = [];
        for (const text of matches) {
            const clean = text.trim();
            if (clean === '') {
                continue;
            }
            sentences.push({ i: sentences.length, text: clean, tokens: this.tokenize(clean) });
        }
        return sentences;
    },

    // 把句子切成词与间隔符，词可点查义。
    tokenize(text) {
        const parts = String(text).split(/(\s+)/);
        const tokens = [];
        let index = 0;
        for (const part of parts) {
            if (part === '') {
                continue;
            }
            if (/^\s+$/.test(part)) {
                tokens.push({ kind: 'space', text: ' ', i: index++ });
            } else {
                const word = part.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
                tokens.push({
                    kind: word.length > 0 ? 'word' : 'punct',
                    text: part,
                    word: word.toLowerCase(),
                    i: index++,
                });
            }
        }
        return tokens;
    },

    // ---- 点词查义 ----
    async onWordTap(event) {
        const word = event.currentTarget.dataset.word;
        if (!word) {
            return;
        }
        this.setData({
            wordPopup: { word: word, phonetic: '', pos: '', meaning: '', example: '', exampleCn: '', loading: true },
        });
        const meaning = await this.lookupWord(word);
        if (this.data.wordPopup && this.data.wordPopup.word === word) {
            this.setData({
                'wordPopup.phonetic': meaning.phonetic || '',
                'wordPopup.pos': meaning.pos || '',
                'wordPopup.meaning': meaning.meaning || '暂无释义',
                'wordPopup.example': meaning.example || '',
                'wordPopup.exampleCn': meaning.exampleCn || '',
                'wordPopup.loading': false,
            });
        }
    },

    closeWordPopup() {
        this.setData({ wordPopup: null });
    },

    stopBubble() {
        // 阻止冒泡，点击弹窗本身不关闭。
    },

    async lookupWord(word) {
        const modelId = await getDefaultModel();
        if (!modelId) {
            return {};
        }
        let answer = '';
        try {
            for await (const chunk of cloud.llm.chat.completions.create({
                model: modelId,
                messages: [
                    { role: 'system', content: 'You are an English dictionary for Chinese learners. Reply with JSON only.' },
                    { role: 'user', content: 'Explain the English word ' + JSON.stringify(word) + ' for a Chinese learner. Reply JSON exactly like: {"phonetic":"/əˈmer.ɪ.kən/","pos":"n.","meaning":"简短中文释义（1-2个义项）","example":"one short English example sentence","exampleCn":"例句的中文翻译"}' },
                ],
                stream: true,
                response_format: { type: 'json_object' },
            })) {
                const delta = chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content;
                if (delta) {
                    answer += delta;
                }
            }
        } catch (error) {
            return {};
        }
        try {
            return JSON.parse(answer);
        } catch (e) {
            return { meaning: answer.trim() };
        }
    },

    // ---- 句子卡 ----
    onSentenceTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        const sentence = this.data.sentences[index];
        if (!sentence) {
            return;
        }
        this.setData({
            sentencePopup: {
                index: index,
                text: sentence.text,
                translation: '',
                transLoading: true,
                recording: false,
                hasRecording: !!this.recordings[index],
            },
        });
        this.loadSentenceTranslation(sentence.text);
    },

    closeSentencePopup() {
        const popup = this.data.sentencePopup;
        if (popup && popup.recording && this.recorder) {
            this.recorder.stop();
        }
        this.setData({ sentencePopup: null });
    },

    async loadSentenceTranslation(text) {
        const key = 'sent_zh_' + text;
        const cached = wx.getStorageSync(key);
        if (cached) {
            this.setData({ 'sentencePopup.translation': cached, 'sentencePopup.transLoading': false });
            return;
        }
        const modelId = await getDefaultModel();
        let answer = '';
        if (modelId) {
            try {
                for await (const chunk of cloud.llm.chat.completions.create({
                    model: modelId,
                    messages: [
                        { role: 'system', content: 'You are a translator for Chinese English learners. Reply with the Chinese translation only, no explanations.' },
                        { role: 'user', content: 'Translate to natural Chinese: ' + JSON.stringify(text) },
                    ],
                    stream: true,
                })) {
                    const delta = chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content;
                    if (delta) {
                        answer += delta;
                    }
                }
            } catch (error) {
                answer = '';
            }
        }
        const zh = answer.trim();
        if (zh) {
            try {
                wx.setStorageSync(key, zh);
            } catch (e) {
                // 缓存失败不影响使用
            }
        }
        if (this.data.sentencePopup && this.data.sentencePopup.text === text) {
            this.setData({ 'sentencePopup.translation': zh || '暂无翻译', 'sentencePopup.transLoading': false });
        }
    },

    toggleTranslation() {
        this.setData({ showTranslation: !this.data.showTranslation });
    },

    // ---- 加入生词本 ----
    async saveWord() {
        if (this.data.savingWord) {
            return;
        }
        const popup = this.data.wordPopup;
        if (!popup || !popup.word) {
            return;
        }
        this.setData({ savingWord: true });
        const sessionResult = await getApp().ensureSession();
        const session = sessionResult && !sessionResult.error ? sessionResult.data : null;
        if (!session) {
            this.setData({ savingWord: false });
            wx.showToast({ title: '请先登录', icon: 'none' });
            return;
        }
        const result = await cloud.database.from('words').insert({
            word: popup.word,
            definition: (popup.pos ? popup.pos + ' ' : '') + popup.meaning,
            source_title: this.data.article ? this.data.article.title : '',
        }).select('id');
        this.setData({ savingWord: false });
        if (result.error) {
            wx.showToast({ title: result.error.message || '保存失败', icon: 'none' });
            return;
        }
        wx.showToast({ title: '已加入生词本', icon: 'success' });
        this.closeWordPopup();
    },
});
