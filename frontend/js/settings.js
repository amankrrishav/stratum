const LOOKBACK_STEPS = [5, 10, 30, 90];

export const DEFAULT_SETTINGS = {
  z_threshold: 2.0,
  min_size: 10000,
  min_notional: 200000,
  size_mode: 'or',
  lookback_days: 30,
  stale_ms: 500,
  auto_stale: true,
  auto_adv: true,
  exclude_retail_subpenny: true,
  suppress_auction: true,
};

export class SettingsPanel {
  constructor({ onApply, onBackfill }) {
    this.overlay = document.getElementById('settings-overlay');
    this.btn = document.getElementById('settings-btn');
    this.zSlider = document.getElementById('z-slider');
    this.sizeSlider = document.getElementById('size-slider');
    this.notionalSlider = document.getElementById('notional-slider');
    this.sizeModeSelect = document.getElementById('size-mode-select');
    this.daysSlider = document.getElementById('days-slider');
    this.staleSlider = document.getElementById('stale-slider');
    this.autoStaleToggle = document.getElementById('auto-stale-toggle');
    this.autoAdvToggle = document.getElementById('auto-adv-toggle');
    this.retailFilterToggle = document.getElementById('retail-filter-toggle');
    this.auctionToggle = document.getElementById('auction-toggle');

    this.state = { ...DEFAULT_SETTINGS };
    this._bindEvents(onApply, onBackfill);
    this._syncUI();
  }

  _bindEvents(onApply, onBackfill) {
    this.btn.addEventListener('click', () => this.toggle());
    document.getElementById('settings-close-btn').addEventListener('click', () => this.close());

    const updateLabels = () => {
      document.getElementById('z-val').textContent = `${(this.zSlider.value / 10).toFixed(1)}σ`;
      document.getElementById('size-val').textContent = (Number(this.sizeSlider.value) * 1000).toLocaleString();
      const notVal = Number(this.notionalSlider.value) * 100000;
      document.getElementById('notional-val').textContent =
        notVal >= 1000000 ? `$${(notVal / 1000000).toFixed(1)}M` : `$${(notVal / 1000).toFixed(0)}K`;
      document.getElementById('days-val').textContent = `${LOOKBACK_STEPS[Number(this.daysSlider.value)]}d`;
      document.getElementById('stale-val').textContent = `${this.staleSlider.value}ms`;
    };

    [this.zSlider, this.sizeSlider, this.notionalSlider, this.daysSlider, this.staleSlider].forEach((el) => {
      el.addEventListener('input', updateLabels);
    });

    document.getElementById('apply-settings-btn').addEventListener('click', () => {
      this.state = {
        z_threshold: Number(this.zSlider.value) / 10,
        min_size: Number(this.sizeSlider.value) * 1000,
        min_notional: Number(this.notionalSlider.value) * 100000,
        size_mode: this.sizeModeSelect.value,
        lookback_days: LOOKBACK_STEPS[Number(this.daysSlider.value)],
        stale_ms: Number(this.staleSlider.value),
        auto_stale: this.autoStaleToggle.checked,
        auto_adv: this.autoAdvToggle.checked,
        exclude_retail_subpenny: this.retailFilterToggle.checked,
        suppress_auction: this.auctionToggle.checked,
      };
      this.close();
      onApply(this.state);
    });

    document.getElementById('fetch-30d-btn').addEventListener('click', () => {
      this.close();
      onBackfill(10);
    });

    document.getElementById('reset-settings-btn').addEventListener('click', () => {
      this.state = { ...DEFAULT_SETTINGS };
      this._syncUI();
      onApply(this.state);
    });
  }

  _syncUI() {
    this.zSlider.value = String(Math.round(this.state.z_threshold * 10));
    this.sizeSlider.value = String(Math.round(this.state.min_size / 1000));
    this.notionalSlider.value = String(Math.round(this.state.min_notional / 100000));
    this.sizeModeSelect.value = this.state.size_mode;
    const idx = Math.max(0, LOOKBACK_STEPS.indexOf(this.state.lookback_days));
    this.daysSlider.value = String(idx);
    this.staleSlider.value = String(this.state.stale_ms);
    this.autoStaleToggle.checked = this.state.auto_stale;
    this.autoAdvToggle.checked = this.state.auto_adv;
    this.retailFilterToggle.checked = this.state.exclude_retail_subpenny;
    this.auctionToggle.checked = this.state.suppress_auction;

    document.getElementById('z-val').textContent = `${this.state.z_threshold.toFixed(1)}σ`;
    document.getElementById('size-val').textContent = this.state.min_size.toLocaleString();
    const n = this.state.min_notional;
    document.getElementById('notional-val').textContent =
      n >= 1000000 ? `$${(n / 1000000).toFixed(1)}M` : `$${(n / 1000).toFixed(0)}K`;
    document.getElementById('days-val').textContent = `${this.state.lookback_days}d`;
    document.getElementById('stale-val').textContent = `${this.state.stale_ms}ms`;
  }

  toggle() {
    const open = this.overlay.classList.toggle('open');
    this.btn.classList.toggle('active', open);
  }

  close() {
    this.overlay.classList.remove('open');
    this.btn.classList.remove('active');
  }
}

