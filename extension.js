import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';

const MAX_DEFS_PER_SOURCE = 2;

const IpaIndicator = GObject.registerClass(
class IpaIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.0, 'IPA Lookup');

        // Icon trên thanh top bar
        let icon = new St.Icon({
            icon_name: 'audio-speakers-symbolic',
            style_class: 'system-status-icon',
        });
        this.add_child(icon);

        this._session = new Soup.Session();
        this._currentWord = null;
        this._focusIdleId = 0;
        this._lookupSeq = 0;
        this._useGoogleTts = true;
        this._speechRate = 1.0;

        // 1. Ô nhập từ
        let entryItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._entry = new St.Entry({
            hint_text: 'Enter an English word or phrase...',
            can_focus: true,
            x_expand: true,
            style: 'min-width: 280px;',
        });
        this._entry.clutter_text.connect('activate', () => {
            this._lookupWord(this._entry.get_text().trim());
        });
        entryItem.add_child(this._entry);
        this.menu.addMenuItem(entryItem);

        // 2. Nhãn hiện IPA
        let resultItem = new PopupMenu.PopupBaseMenuItem({reactive: false});
        this._ipaLabel = new St.Label({
            text: 'IPA will appear here',
            y_align: Clutter.ActorAlign.CENTER,
            style: 'font-size: 14px; font-weight: bold;',
        });
        resultItem.add_child(this._ipaLabel);
        this.menu.addMenuItem(resultItem);

        // 3. Nhãn hiện nghĩa (definition) từ nhiều nguồn trong ScrollView
        let defItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._defScroll = new St.ScrollView({
            style: 'max-height: 260px; width: 340px;',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        let defBox = new St.BoxLayout({vertical: true, x_expand: true});
        this._defLabel = new St.Label({
            text: '',
            x_expand: true,
            style: 'font-size: 12px;',
        });
        this._defLabel.clutter_text.line_wrap = true;
        this._defLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._defLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        defBox.add_child(this._defLabel);
        this._defScroll.set_child(defBox);
        defItem.add_child(this._defScroll);
        this.menu.addMenuItem(defItem);

        // 4. Nút đọc từ (dùng St.Button để không kích hoạt signal 'activate' làm đóng menu)
        let playItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._playButton = new St.Button({
            label: '🔊 Pronounce',
            can_focus: true,
            x_expand: true,
            style_class: 'button',
            style: 'padding: 6px 12px; border-radius: 6px;',
        });
        this._playButton.connect('clicked', () => {
            let word = this._currentWord || this._entry.get_text().trim();
            if (word)
                this._speakWord(word);
        });
        playItem.add_child(this._playButton);
        this.menu.addMenuItem(playItem);

        // 5. Settings menu
        let settingsItem = new PopupMenu.PopupSubMenuMenuItem('⚙️ Settings');

        // 5a. Audio source: Google Translate (online) / Offline (spd-say)
        let sourceItem = new PopupMenu.PopupSwitchMenuItem('Google Translate Audio', this._useGoogleTts);
        sourceItem.connect('toggled', (_item, state) => {
            this._useGoogleTts = state;
        });
        // Keep menu open when toggling switch
        sourceItem.activate = () => {
            sourceItem.toggle();
        };
        settingsItem.menu.addMenuItem(sourceItem);

        // 5b. Speech rate slider (0.5x - 1.5x, default 1.0x at 0.5)
        let speedLabelItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._speedLabel = new St.Label({
            text: 'Speech speed: 1.0x',
            style: 'font-size: 12px;',
        });
        speedLabelItem.add_child(this._speedLabel);
        settingsItem.menu.addMenuItem(speedLabelItem);

        let speedSliderItem = new PopupMenu.PopupBaseMenuItem({activate: false});
        this._speedSlider = new Slider.Slider(0.5);
        this._speedSlider.x_expand = true;
        this._speedSlider.connect('notify::value', () => {
            this._speechRate = Math.round((0.5 + this._speedSlider.value) * 20) / 20;
            this._speedLabel.set_text(`Speech speed: ${this._speechRate.toFixed(2).replace(/0$/, '')}x`);
        });
        speedSliderItem.add_child(this._speedSlider);
        settingsItem.menu.addMenuItem(speedSliderItem);

        this.menu.addMenuItem(settingsItem);

        // Tự động focus vào ô nhập khi bấm mở menu
        this.menu.connect('open-state-changed', (menu, open) => {
            if (!open)
                return;
            if (this._focusIdleId) {
                GLib.source_remove(this._focusIdleId);
                this._focusIdleId = 0;
            }
            this._focusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._focusIdleId = 0;
                if (this._entry)
                    global.stage.set_key_focus(this._entry.clutter_text);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _extractPronunciation(entries) {
        let fallbackIpa = '';
        let fallbackAudio = '';

        for (let entry of entries) {
            if (!fallbackIpa && entry.phonetic)
                fallbackIpa = entry.phonetic;

            if (!entry.phonetics)
                continue;

            for (let p of entry.phonetics) {
                if (p.text && p.audio)
                    return {ipa: p.text, audio: p.audio};
                if (!fallbackIpa && p.text)
                    fallbackIpa = p.text;
                if (!fallbackAudio && p.audio)
                    fallbackAudio = p.audio;
            }
        }

        return {ipa: fallbackIpa, audio: fallbackAudio};
    }

    _extractDictApiDefs(entries) {
        let lines = [];

        for (let entry of entries) {
            if (!entry.meanings)
                continue;

            for (let meaning of entry.meanings) {
                if (!meaning.definitions || meaning.definitions.length === 0)
                    continue;

                let pos = meaning.partOfSpeech ? `(${meaning.partOfSpeech}) ` : '';
                let def = meaning.definitions[0].definition;
                if (def) {
                    lines.push(`• ${pos}${def}`);
                    if (lines.length >= MAX_DEFS_PER_SOURCE)
                        return lines;
                }
            }
        }

        return lines;
    }

    _extractDatamuse(data, queryWord) {
        if (!Array.isArray(data) || data.length === 0)
            return {ipa: '', defs: []};

        // Chọn kết quả khớp chính xác nếu có, không thì lấy phần tử đầu
        let normalized = queryWord.toLowerCase();
        let item = data.find(d => d.word && d.word.toLowerCase() === normalized) || data[0];

        let ipa = '';
        if (Array.isArray(item.tags)) {
            let ipaTag = item.tags.find(t => t.startsWith('ipa_pron:'));
            if (ipaTag) {
                let raw = ipaTag.slice('ipa_pron:'.length).trim();
                if (raw)
                    ipa = raw.startsWith('/') ? raw : `/${raw}/`;
            }
        }

        let defs = [];
        if (Array.isArray(item.defs)) {
            for (let d of item.defs) {
                let parts = d.split('\t');
                let pos = parts.length > 1 ? `(${parts[0].trim()}) ` : '';
                let text = (parts.length > 1 ? parts.slice(1).join(' ') : d).trim();
                if (text) {
                    defs.push(`• ${pos}${text}`);
                    if (defs.length >= MAX_DEFS_PER_SOURCE)
                        break;
                }
            }
        }

        return {ipa, defs};
    }

    _extractUrbanDefs(data) {
        if (!data || !Array.isArray(data.list))
            return [];

        let defs = [];
        for (let item of data.list) {
            if (!item.definition)
                continue;

            let clean = item.definition
                .replace(/\[|\]/g, '')
                .replace(/\r?\n+/g, ' ')
                .trim();
            if (clean) {
                defs.push(`• ${clean}`);
                if (defs.length >= MAX_DEFS_PER_SOURCE)
                    break;
            }
        }

        return defs;
    }

    _fetchJson(url, seq, onResult) {
        let message = Soup.Message.new('GET', url);
        this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, null, (session, res) => {
            if (!this._session || seq !== this._lookupSeq)
                return;

            try {
                let bytes = session.send_and_read_finish(res);
                if (message.get_status() !== Soup.Status.OK) {
                    onResult(null);
                    return;
                }
                let decoder = new TextDecoder('utf-8');
                onResult(JSON.parse(decoder.decode(bytes.get_data())));
            } catch (_e) {
                onResult(null);
            }
        });
    }

    _lookupWord(word) {
        if (!word || !this._session)
            return;

        let seq = ++this._lookupSeq;
        this._currentWord = word;
        this._ipaLabel.set_text('Searching...');
        this._defLabel.set_text('');

        let state = {
            pending: 3,
            dictIpa: '',
            datamuseIpa: '',
            sections: {
                dict: [],
                datamuse: [],
                urban: [],
            },
        };

        let render = () => {
            let ipa = state.dictIpa || state.datamuseIpa;
            let blocks = [];
            if (state.sections.dict.length > 0)
                blocks.push(`[DictionaryAPI]\n${state.sections.dict.join('\n')}`);
            if (state.sections.datamuse.length > 0)
                blocks.push(`[Datamuse]\n${state.sections.datamuse.join('\n')}`);
            if (state.sections.urban.length > 0)
                blocks.push(`[Urban Dictionary]\n${state.sections.urban.join('\n')}`);

            if (ipa)
                this._ipaLabel.set_text(ipa);

            if (blocks.length > 0)
                this._defLabel.set_text(blocks.join('\n\n'));

            if (state.pending === 0 && !ipa && blocks.length === 0) {
                let parts = word.split(/[\s-]+/).filter(p => p.length > 0);
                if (parts.length > 1) {
                    this._lookupParts(parts.slice(0, 5), word.includes('-') ? ' - ' : ' ', seq);
                } else {
                    this._ipaLabel.set_text('No IPA available');
                    this._defLabel.set_text('No definitions found');
                }
            } else if (state.pending === 0) {
                if (!ipa)
                    this._ipaLabel.set_text('No IPA available');
                if (blocks.length === 0)
                    this._defLabel.set_text('No definitions found');
            }
        };

        let done = () => {
            state.pending--;
            render();
        };

        // 1. DictionaryAPI
        let dictUrl = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
        this._fetchJson(dictUrl, seq, data => {
            if (Array.isArray(data) && data.length > 0) {
                state.dictIpa = this._extractPronunciation(data).ipa;
                state.sections.dict = this._extractDictApiDefs(data);
            }
            done();
        });

        // 2. Datamuse API (hỗ trợ từ ghép, phrasal verb + IPA)
        let datamuseUrl = `https://api.datamuse.com/words?sp=${encodeURIComponent(word)}&md=dr&ipa=1&max=3`;
        this._fetchJson(datamuseUrl, seq, data => {
            let parsed = this._extractDatamuse(data, word);
            state.datamuseIpa = parsed.ipa;
            state.sections.datamuse = parsed.defs;
            done();
        });

        // 3. Urban Dictionary API (slang, thành ngữ, nghĩa đời thường)
        let urbanUrl = `https://api.urbandictionary.com/v0/define?term=${encodeURIComponent(word)}`;
        this._fetchJson(urbanUrl, seq, data => {
            state.sections.urban = this._extractUrbanDefs(data);
            done();
        });
    }

    _lookupParts(parts, ipaSeparator, seq) {
        let results = parts.map(part => ({part, ipa: '', defs: []}));
        let pending = parts.length;

        let renderParts = () => {
            let ipas = results.map(r => r.ipa || r.part);
            let hasAnyIpa = results.some(r => r.ipa);
            if (hasAnyIpa)
                this._ipaLabel.set_text(ipas.join(ipaSeparator));
            else if (pending === 0)
                this._ipaLabel.set_text('No IPA available');

            let blocks = [];
            for (let r of results) {
                if (r.defs.length > 0)
                    blocks.push(`[Part: ${r.part}]\n${r.defs.join('\n')}`);
            }

            if (blocks.length > 0)
                this._defLabel.set_text(blocks.join('\n\n'));
            else if (pending === 0)
                this._defLabel.set_text('No definitions found');
        };

        results.forEach(item => {
            let dictUrl = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(item.part)}`;
            this._fetchJson(dictUrl, seq, data => {
                if (Array.isArray(data) && data.length > 0) {
                    item.ipa = this._extractPronunciation(data).ipa;
                    item.defs = this._extractDictApiDefs(data);
                }

                if (!item.ipa || item.defs.length === 0) {
                    let dmUrl = `https://api.datamuse.com/words?sp=${encodeURIComponent(item.part)}&md=dr&ipa=1&max=1`;
                    this._fetchJson(dmUrl, seq, dmData => {
                        let parsed = this._extractDatamuse(dmData, item.part);
                        if (!item.ipa)
                            item.ipa = parsed.ipa;
                        if (item.defs.length === 0)
                            item.defs = parsed.defs;
                        pending--;
                        renderParts();
                    });
                } else {
                    pending--;
                    renderParts();
                }
            });
        });
    }

    _speakWord(word) {
        if (!this._useGoogleTts) {
            this._speakOffline(word);
            return;
        }

        let networkAvailable = Gio.NetworkMonitor.get_default().get_network_available();
        if (!networkAvailable) {
            this._speakOffline(word);
            return;
        }

        let ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(word)}`;
        let rateStr = this._speechRate.toFixed(2);
        let argv = null;
        if (GLib.find_program_in_path('ffplay'))
            argv = ['ffplay', '-nodisp', '-autoexit', '-loglevel', 'quiet', '-af', `atempo=${rateStr}`, ttsUrl];
        else if (GLib.find_program_in_path('mpv'))
            argv = ['mpv', '--no-video', '--really-quiet', `--speed=${rateStr}`, ttsUrl];
        else if (GLib.find_program_in_path('gst-play-1.0'))
            argv = ['gst-play-1.0', '--quiet', '--no-interactive', ttsUrl];

        if (!argv) {
            this._speakOffline(word);
            return;
        }

        try {
            let proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
            proc.wait_check_async(null, (p, res) => {
                try {
                    if (!p.wait_check_finish(res))
                        this._speakOffline(word);
                } catch (_e) {
                    this._speakOffline(word);
                }
            });
        } catch (_e) {
            this._speakOffline(word);
        }
    }

    _speakOffline(word) {
        try {
            if (!GLib.find_program_in_path('spd-say')) {
                logError(new Error('spd-say is not installed'));
                return;
            }

            let spdRate = String(Math.round((this._speechRate - 1.0) * 100));
            Gio.Subprocess.new(
                ['spd-say', '-l', 'en', '-r', spdRate, '--', word],
                Gio.SubprocessFlags.NONE
            );
        } catch (e) {
            logError(e);
        }
    }

    destroy() {
        if (this._focusIdleId) {
            GLib.source_remove(this._focusIdleId);
            this._focusIdleId = 0;
        }
        if (this._session) {
            this._session.abort();
            this._session = null;
        }
        super.destroy();
    }
});

export default class IpaLookupExtension extends Extension {
    enable() {
        this._indicator = new IpaIndicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }
}
