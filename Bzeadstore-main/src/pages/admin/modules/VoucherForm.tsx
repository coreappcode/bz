import {
  useEffect, useRef, useState,
} from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, Save, X,
} from 'lucide-react';
import { VoucherType, VoucherVisibility } from '../../../lib/voucher/types';
import {
  adminCreateVoucher, adminUpdateVoucher, adminGetVoucherDetails,
  type VoucherCreate, type VoucherUpdate,
} from '../../../lib/voucher';
import { toStripeAmount, fromStripeAmount } from '../../../lib/stripeService';

/** Convert an ISO timestamp (with timezone) from the server to the local
 *  "YYYY-MM-DDTHH:mm" string needed by <input type="datetime-local">. */
export function isoToLocalDateTime(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Convert a local "YYYY-MM-DDTHH:mm" string from <input type="datetime-local">
 *  to a full ISO string. Returns undefined when empty. */
export function localToIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return new Date(value).toISOString();
}

export default function VoucherForm() {
  const navigate = useNavigate();
  const { id } = useParams();
  const isEdit = Boolean(id);

  const [mode] = useState<'create' | 'edit'>(isEdit ? 'edit' : 'create');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const errorRef = useRef<HTMLDivElement>(null);

  const scrollErrorIntoView = () => {
    errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const [form, setForm] = useState({
    code: '',
    name: '',
    description: '',
    type: 'PERCENTAGE',
    value: '',
    minOrderAmount: '',
    status: 'DRAFT',
    currency: 'INR',
    stackable: false,
    visibility: 'PUBLIC',
    createdBy: '',
    eligibility: {
      applicableProductIds: [],
      applicableCategoryIds: [],
      excludedProductIds: [],
      excludedCategoryIds: [],
      firstOrderOnly: false,
      allowedUserIds: [],
    },
  } as unknown as VoucherCreate);

  const [immutableFields, setImmutableFields] = useState<Set<string>>(new Set());

  const loadVoucher = async (voucherId: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await adminGetVoucherDetails(voucherId);
      if (result.error) {
        setError(result.error);
        setLoading(false);
        return;
      }
      const data = result.data;
      if (!data || !data.ok) {
        setError(data?.error as string || 'Voucher not found');
        setLoading(false);
        return;
      }

      const currency = (data.currency as string) || 'INR';
      const voucherType = (data.type as VoucherType) || 'PERCENTAGE';
      const rawValue = data.value as number;

      // Determine which fields are immutable once redeemed
      const stats = (data as { stats?: { totalRedemptions?: number } | null }).stats;
      const hasRedemptions = (stats?.totalRedemptions ?? 0) > 0;
      const locked = new Set<string>(hasRedemptions ? ['type', 'value', 'currency', 'code'] : []);

      setForm({
        code: data.code as string,
        name: data.name as string,
        description: data.description as string,
        type: voucherType,
        // Server stores paise/smallest unit; PERCENTAGE value is already a percentage.
        // Keep display as a raw string so the user can type freely; convert on save.
        value: (voucherType === 'PERCENTAGE' ? String(rawValue) : String(fromStripeAmount(rawValue, currency))) as unknown as number,
        maxDiscountAmount: data.maxDiscountAmount != null
          ? (String(fromStripeAmount(data.maxDiscountAmount as number, currency)) as unknown as number)
          : undefined,
        minOrderAmount: data.minOrderAmount != null
          ? (String(fromStripeAmount(data.minOrderAmount as number, currency)) as unknown as number)
          : ('' as unknown as number),
        startsAt: isoToLocalDateTime(data.startsAt as string | undefined),
        expiresAt: isoToLocalDateTime(data.expiresAt as string | undefined),
        status: data.status as 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'EXPIRED',
        usageLimitTotal: data.usageLimitTotal as number | undefined
          ? ((String(data.usageLimitTotal as number)) as unknown as number)
          : undefined,
        usageLimitPerUser: data.usageLimitPerUser as number | undefined
          ? ((String(data.usageLimitPerUser as number)) as unknown as number)
          : undefined,
        eligibility: data.eligibility as any,
        stackable: data.stackable as boolean,
        currency: data.currency as string,
        campaign: data.campaign as string | undefined,
        visibility: (data.visibility as 'PUBLIC' | 'LINK_ONLY') ?? 'PUBLIC',
        createdBy: data.createdBy as string,
      });
      setImmutableFields(locked);
      setLoading(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load voucher');
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isEdit && id) {
      loadVoucher(id);
    } else {
      setLoading(false);
    }
  }, [isEdit, id]);

  const handleInputChange = (key: string, value: unknown) => {
    setForm(prev => ({ ...prev, [key]: value } as VoucherCreate));
  };

  const toggleEligibilityItem = (key: string, item: string) => {
    setForm(prev => {
      const current = (prev.eligibility as any)[key] as string[] ?? [];
      const next = current.includes(item)
        ? current.filter(i => i !== item)
        : [...current, item];
      return {
        ...prev,
        eligibility: { ...prev.eligibility, [key]: next } as any,
      };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const currency = form.currency || 'INR';

      // Parse display strings into numbers; empty stays empty (undefined).
      const parseDisplay = (v: string | number | undefined | null): number | undefined => {
        if (v === undefined || v === null || v === '') return undefined;
        const n = parseFloat(String(v));
        return Number.isNaN(n) ? undefined : n;
      };

      const valueNum = parseDisplay(form.value);
      const maxDiscountNum = parseDisplay(form.maxDiscountAmount);
      const minOrderNum = parseDisplay(form.minOrderAmount);
      const usageLimitTotalNum = parseDisplay(form.usageLimitTotal);
      const usageLimitPerUserNum = parseDisplay(form.usageLimitPerUser);

      // Validate value based on type.
      if (form.type === 'PERCENTAGE') {
        if (valueNum === undefined || valueNum < 1 || valueNum > 100) {
          setError('Value must be between 1 and 100 for a percentage voucher');
          setSaving(false);
          scrollErrorIntoView();
          return;
        }
      } else if (form.type === 'FIXED_AMOUNT') {
        if (valueNum === undefined || valueNum <= 0) {
          setError('Value must be greater than 0 for a fixed-amount voucher');
          setSaving(false);
          scrollErrorIntoView();
          return;
        }
      }

      // ── Client-side validation ──
      // Name is required.
      if (!form.name || !form.name.trim()) {
        setError('Name is required');
        setSaving(false);
        scrollErrorIntoView();
        return;
      }
      // Code is required for public vouchers.
      if (form.visibility === 'PUBLIC' && (!form.code || !form.code.trim())) {
        setError('Code is required for public vouchers');
        setSaving(false);
        scrollErrorIntoView();
        return;
      }
      // A code, when present, must be 4-40 characters of A-Z, 0-9, hyphens, underscores.
      if (form.code && form.code.trim()) {
        const code = form.code.trim();
        if (code.length < 4 || code.length > 40 || !/^[A-Z0-9_-]+$/.test(code)) {
          setError('Code must be 4-40 characters (A-Z, 0-9, hyphens, underscores)');
          setSaving(false);
          scrollErrorIntoView();
          return;
        }
      }
      // Expiry must be after start if both are set.
      if (form.startsAt && form.expiresAt && new Date(form.expiresAt) <= new Date(form.startsAt)) {
        setError('Expiry must be after the start date');
        setSaving(false);
        scrollErrorIntoView();
        return;
      }

      if (mode === 'create') {
        const payload: VoucherCreate = {
          ...form,
          createdBy: form.createdBy || '',
        } as VoucherCreate;
        payload.startsAt = localToIso(form.startsAt);
        payload.expiresAt = localToIso(form.expiresAt);
        // Convert display rupees to server paise/smallest unit.
        // PERCENTAGE value is already a percentage — do not convert it.
        if (form.type !== 'PERCENTAGE') {
          payload.value = valueNum != null ? toStripeAmount(valueNum, currency) : 0;
        } else {
          payload.value = valueNum != null ? Math.round(valueNum) : 0;
        }
        payload.maxDiscountAmount = maxDiscountNum != null ? toStripeAmount(maxDiscountNum, currency) : undefined;
        payload.minOrderAmount = minOrderNum != null ? toStripeAmount(minOrderNum, currency) : 0;
        payload.usageLimitTotal = usageLimitTotalNum;
        payload.usageLimitPerUser = usageLimitPerUserNum;
        const result = await adminCreateVoucher(payload);
        // Never navigate or show success unless the result contains a non-empty id.
        if (result.error || !result.data || !result.data.id) {
          setError(result.error || 'Failed to create voucher');
          setSaving(false);
          scrollErrorIntoView();
          return;
        }
        const { code, id } = result.data;
        setSuccessMsg(`Voucher "${code}" created`);
        setTimeout(() => navigate(`/admin/vouchers/${id}`), 1500);
      } else if (mode === 'edit' && id) {
        const payload: VoucherUpdate = { ...form } as VoucherUpdate;
        payload.startsAt = localToIso(form.startsAt);
        payload.expiresAt = localToIso(form.expiresAt);
        if (form.type !== 'PERCENTAGE') {
          payload.value = valueNum != null ? toStripeAmount(valueNum, currency) : undefined;
        } else {
          payload.value = valueNum != null ? Math.round(valueNum) : undefined;
        }
        payload.maxDiscountAmount = maxDiscountNum != null ? toStripeAmount(maxDiscountNum, currency) : undefined;
        payload.minOrderAmount = minOrderNum != null ? toStripeAmount(minOrderNum, currency) : undefined;
        payload.usageLimitTotal = usageLimitTotalNum;
        payload.usageLimitPerUser = usageLimitPerUserNum;
        // Strip immutable fields if they were locked
        immutableFields.forEach(field => {
          delete (payload as any)[field];
        });
        const result = await adminUpdateVoucher(id, payload);
        // Never navigate or show success unless there is no error.
        if (result.error) {
          setError(result.error);
          setSaving(false);
          scrollErrorIntoView();
          return;
        }
        setSuccessMsg(`Voucher updated`);
        setTimeout(() => navigate(`/admin/vouchers/${id}`), 1500);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
      setSaving(false);
      scrollErrorIntoView();
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    navigate('/admin/vouchers');
  };

  const isLocked = (field: string) => immutableFields.has(field);

  if (loading) {
    return (
      <div className="flex min-h-screen bg-gray-100">
        <div className="flex-1 flex flex-col">
          <div className="border-b border-gray-100 bg-white">
            <div className="max-w-7xl mx-auto px-4 py-4 flex items-center gap-3">
              <span className="sr-only">Loading voucher…</span>
            </div>
          </div>
          <main className="flex-1 overflow-x-hidden pt-20 pb-20 lg:pb-4">
            <div className="max-w-7xl mx-auto px-4 py-6">
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900">Loading…</h1>
            </div>
          </main>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-gray-100">
      <div className="flex-1 flex flex-col">
        <div className="border-b border-gray-100 bg-white">
          <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
            <div>
              <button
                onClick={handleCancel}
                className="flex items-center gap-1.5 text-sm font-medium text-gray-600 hover:text-gray-700"
              >
                <ArrowLeft className="w-4 h-4" /> Back to Vouchers
              </button>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 mt-2">
                {isEdit ? 'Edit Voucher' : 'Create Voucher'}
              </h1>
            </div>
            <div className="text-right">
              {successMsg && (
                <span className="text-xs font-medium text-green-700">{successMsg}</span>
              )}
            </div>
          </div>
        </div>
        <main className="flex-1 overflow-x-hidden pt-20 pb-20 lg:pb-4">
          <div className="max-w-3xl mx-auto px-4 py-6">
            <form onSubmit={handleSave} className="space-y-5">
              {/* Code */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                  Code {form.visibility !== 'LINK_ONLY' ? <span className="text-red-500" aria-hidden="true">*</span> : null}
                </label>
                <input
                  type="text"
                  value={form.code || ''}
                  onChange={e => handleInputChange('code', e.target.value.toUpperCase())}
                  disabled={isLocked('code') || isEdit}
                  placeholder={form.visibility === 'LINK_ONLY' && !form.code ? 'will be generated' : 'e.g. SUMMER20'}
                  className={`w-full px-3 py-2 rounded border text-sm ${isLocked('code') || isEdit ? 'bg-gray-100 text-gray-500 cursor-not-allowed' : 'border-gray-300 focus:ring-1 focus:ring-amber-500 outline-none'}`}
                  maxLength={40}
                />
                <p className="text-xs text-gray-500">
                  {form.visibility === 'LINK_ONLY'
                    ? 'Optional. Left blank, a 12-character code is generated automatically. Stored uppercase.'
                    : '4-40 characters. A-Z, 0-9, hyphens, underscores. Stored uppercase.'}
                  {isLocked('code') ? ' Locked once redeemed.' : ''}
                </p>
              </div>

              {/* Name */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                  Name <span className="text-red-500" aria-hidden="true">*</span>
                </label>
                <input
                  type="text"
                  value={form.name || ''}
                  onChange={e => handleInputChange('name', e.target.value)}
                  disabled={isEdit && isLocked('name')}
                  placeholder="e.g. Summer Sale 20%"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                  maxLength={200}
                />
              </div>

              {/* Description */}
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Description</label>
                <textarea
                  value={form.description || ''}
                  onChange={e => handleInputChange('description', e.target.value)}
                  rows={3}
                  placeholder="Optional description shown to customers"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                  maxLength={1000}
                />
              </div>

              {/* Type */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                  Type <span className="text-red-500" aria-hidden="true">*</span>
                </label>
                <select
                  value={form.type}
                  onChange={e => handleInputChange('type', e.target.value as VoucherType)}
                  disabled={isLocked('type')}
                  className={`w-full px-3 py-2 rounded border text-sm ${isLocked('type') ? 'bg-gray-100 text-gray-500 cursor-not-allowed' : 'border-gray-300 focus:ring-1 focus:ring-amber-500 outline-none'}`}
                >
                  <option value="PERCENTAGE">Percentage (%)</option>
                  <option value="FIXED_AMOUNT">Fixed Amount</option>
                  <option value="FREE_SHIPPING">Free Shipping</option>
                </select>
                <p className="text-xs text-gray-500">
                  {form.type === 'PERCENTAGE' ? 'Discount % of eligible subtotal.'
                   : form.type === 'FIXED_AMOUNT' ? 'Fixed amount off eligible subtotal.'
                   : 'Shipping fee becomes zero.'}
                </p>
              </div>

              {/* Value */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                  {form.type === 'PERCENTAGE' ? 'Value (%)' : 'Value (₹)'} <span className="text-red-500" aria-hidden="true">*</span>
                </label>
                <input
                  type="text"
                  step="0.01"
                  value={String(form.value ?? '')}
                  onChange={e => handleInputChange('value', e.target.value)}
                  disabled={isLocked('value')}
                  min={form.type === 'PERCENTAGE' ? 1 : 0}
                  max={form.type === 'PERCENTAGE' ? 100 : undefined}
                  placeholder={form.type === 'PERCENTAGE' ? '1-100' : 'e.g. 500'}
                  className={`w-full px-3 py-2 rounded border text-sm ${isLocked('value') ? 'bg-gray-100 text-gray-500 cursor-not-allowed' : 'border-gray-300 focus:ring-1 focus:ring-amber-500 outline-none'}`}
                />
                <p className="text-xs text-gray-500">
                  {form.type === 'PERCENTAGE' ? 'Percentage 1-100. Rounded down to smallest unit.'
                   : form.type === 'FIXED_AMOUNT' ? 'Amount in the voucher\u2019s currency (e.g. \u20B9500). Up to 2 decimals.'
                   : 'Ignored for free shipping.'}
                </p>
              </div>

              {/* Max discount */}
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Maximum Discount (₹)</label>
                <input
                  type="text"
                  step="0.01"
                  value={String(form.maxDiscountAmount ?? '')}
                  onChange={e => handleInputChange('maxDiscountAmount', e.target.value)}
                  min={0}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
                <p className="text-xs text-gray-500">Optional cap on the discount amount.</p>
              </div>

              {/* Min order */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                  Min Order (₹)
                </label>
                <input
                  type="text"
                  step="0.01"
                  value={String(form.minOrderAmount ?? '')}
                  onChange={e => handleInputChange('minOrderAmount', e.target.value)}
                  min={0}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
                <p className="text-xs text-gray-500">Minimum eligible cart subtotal required.</p>
              </div>

              {/* Currency */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                  Currency <span className="text-red-500" aria-hidden="true">*</span>
                </label>
                <select
                  value={form.currency}
                  onChange={e => handleInputChange('currency', e.target.value)}
                  disabled={isLocked('currency')}
                  className={`w-full px-3 py-2 rounded border text-sm ${isLocked('currency') ? 'bg-gray-100 text-gray-500 cursor-not-allowed' : 'border-gray-300 focus:ring-1 focus:ring-amber-500 outline-none'}`}
                >
                  <option value="GBP">GBP</option>
                  <option value="INR">INR</option>
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                </select>
                <p className="text-xs text-gray-500">
                  Must match cart currency. Locked once redeemed.
                </p>
              </div>

              {/* Status */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                  Status
                </label>
                <select
                  value={form.status}
                  onChange={e => handleInputChange('status', e.target.value as any)}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                >
                  <option value="DRAFT">Draft</option>
                  <option value="ACTIVE">Active</option>
                  <option value="PAUSED">Paused</option>
                </select>
                <p className="text-xs text-gray-500">Expired is set automatically by the system.</p>
              </div>

              {/* Visibility */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                  Visibility
                </label>
                <select
                  value={form.visibility}
                  onChange={e => handleInputChange('visibility', e.target.value as VoucherVisibility)}
                  disabled={isEdit && isLocked('code')}
                  className={`w-full px-3 py-2 rounded border text-sm ${isEdit && isLocked('code') ? 'bg-gray-100 text-gray-500 cursor-not-allowed' : 'border-gray-300 focus:ring-1 focus:ring-amber-500 outline-none'}`}
                >
                  <option value="PUBLIC">Public (listed to customers)</option>
                  <option value="LINK_ONLY">Link only (not listed, redeemable via direct link)</option>
                </select>
                <p className="text-xs text-gray-500">
                  {form.visibility === 'LINK_ONLY'
                    ? 'Not shown in the public vouchers list. Customers redeem using the direct link from the voucher details page.'
                    : 'Shown in the public vouchers list and redeemable by any customer.'}
                </p>
              </div>

              {/* Usage limits */}
              <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
                <h3 className="text-sm font-semibold text-gray-900 mb-3">Usage Limits</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700">Total Usage Limit</label>
                    <input
                      type="text"
                      value={String(form.usageLimitTotal ?? '')}
                      onChange={e => handleInputChange('usageLimitTotal', e.target.value)}
                      min={0}
                      placeholder="Unlimited"
                      className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                    />
                    <p className="text-xs text-gray-500">Total redemptions across all users.</p>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700">Per-User Limit</label>
                    <input
                      type="text"
                      value={String(form.usageLimitPerUser ?? '')}
                      onChange={e => handleInputChange('usageLimitPerUser', e.target.value)}
                      min={0}
                      placeholder="Unlimited"
                      className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                    />
                    <p className="text-xs text-gray-500">Redemptions per user.</p>
                  </div>
                </div>
              </div>

              {/* Dates */}
              <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
                <h3 className="text-sm font-semibold text-gray-900 mb-3">Validity</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700">Starts At</label>
                    <input
                      type="datetime-local"
                      value={form.startsAt || ''}
                      onChange={e => handleInputChange('startsAt', e.target.value || undefined)}
                      className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700">Expires At</label>
                    <input
                      type="datetime-local"
                      value={form.expiresAt || ''}
                      onChange={e => handleInputChange('expiresAt', e.target.value || undefined)}
                      className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                    />
                    <p className="text-xs text-gray-500">Voucher also expires by date at validation time.</p>
                  </div>
                </div>
              </div>

              {/* Campaign */}
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Campaign (optional)</label>
                <input
                  type="text"
                  value={form.campaign || ''}
                  onChange={e => handleInputChange('campaign', e.target.value.toUpperCase())}
                  placeholder="e.g. BLUE_LIGHT_CARD"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                  maxLength={40}
                />
                <p className="text-xs text-gray-500">Partner campaign label. A-Z, 0-9, hyphens, underscores.</p>
              </div>

              {/* Stackable */}
              <div className="space-y-2">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.stackable ?? false}
                    onChange={e => handleInputChange('stackable', e.target.checked)}
                    className="w-4 h-4 text-amber-600 rounded border-gray-300"
                  />
                  <span className="text-sm font-medium text-gray-700">Stackable with other vouchers</span>
                </label>
                <p className="text-xs text-gray-500">If disabled, this voucher cannot combine with another voucher on the same order.</p>
              </div>

              {/* Eligibility */}
              <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
                <h3 className="text-sm font-semibold text-gray-900 mb-3">Eligibility Rules</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700">Applicable Products</label>
                    <div className="flex flex-wrap gap-1.5">
                      {(form.eligibility as any)?.applicableProductIds?.map((id: string) => (
                        <span key={id} className="flex items-center gap-1 px-2 py-1 text-xs bg-blue-50 text-blue-700 rounded border border-blue-200">
                          {id.slice(0, 8)}…
                          <button
                            onClick={() => toggleEligibilityItem('applicableProductIds', id)}
                            className="ml-1 text-blue-500 hover:text-blue-700"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                      <input
                        type="text"
                        placeholder="Product ID…"
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const val = (e.target as HTMLInputElement).value.trim();
                            if (val) {
                              toggleEligibilityItem('applicableProductIds', val);
                              (e.target as HTMLInputElement).value = '';
                            }
                          }
                        }}
                        className="flex-1 min-w-0 px-2 py-1.5 border border-gray-300 rounded text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                      />
                    </div>
                    <p className="text-xs text-gray-500">Only these products count toward the discount.</p>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-gray-700">Excluded Products</label>
                    <div className="flex flex-wrap gap-1.5">
                      {(form.eligibility as any)?.excludedProductIds?.map((id: string) => (
                        <span key={id} className="flex items-center gap-1 px-2 py-1 text-xs bg-red-50 text-red-700 rounded border border-red-200">
                          {id.slice(0, 8)}…
                          <button
                            onClick={() => toggleEligibilityItem('excludedProductIds', id)}
                            className="ml-1 text-red-500 hover:text-red-700"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                      <input
                        type="text"
                        placeholder="Product ID…"
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const val = (e.target as HTMLInputElement).value.trim();
                            if (val) {
                              toggleEligibilityItem('excludedProductIds', val);
                              (e.target as HTMLInputElement).value = '';
                            }
                          }
                        }}
                        className="flex-1 min-w-0 px-2 py-1.5 border border-gray-300 rounded text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                      />
                    </div>
                    <p className="text-xs text-gray-500">Excluded products never count.</p>
                  </div>
                </div>
                <div className="mt-4">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={(form.eligibility as any)?.firstOrderOnly ?? false}
                      onChange={e => handleInputChange('firstOrderOnly', e.target.checked)}
                      className="w-4 h-4 text-amber-600 rounded border-gray-300"
                    />
                    <span className="text-sm font-medium text-gray-700">First order only</span>
                  </label>
                </div>
              </div>

              {/* Created by */}
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Created By</label>
                <input
                  type="text"
                  value={form.createdBy || ''}
                  onChange={e => handleInputChange('createdBy', e.target.value)}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
              </div>

              {/* Submit */}
              {error && (
                <div ref={errorRef} className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-red-700 text-sm mb-3 flex items-center justify-between w-full">
                  <span>{error}</span>
                  <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600"><X className="w-4 h-4" /></button>
                </div>
              )}
              <div className="flex gap-3 pt-4">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2.5 bg-amber-600 text-white rounded-lg font-semibold text-sm hover:bg-amber-700 disabled:opacity-60 flex items-center gap-1.5"
                >
                  <Save className="w-4 h-4" />
                  {saving ? 'Saving…' : isEdit ? 'Update Voucher' : 'Create Voucher'}
                </button>
                <button
                  type="button"
                  onClick={handleCancel}
                  className="px-4 py-2.5 border border-gray-300 rounded-lg text-gray-700 font-semibold text-sm hover:bg-gray-100"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </main>
      </div>
    </div>
  );
}
