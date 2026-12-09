import React, { useState, useEffect, useRef } from 'react';
import { X, User, Mail, Phone, CheckCircle, ChevronDown, FileText, MapPin, Plus, Trash2 } from 'lucide-react';
import { Product } from '../types';
import { allowsManualInstallationPrice, allowsManualStructurePrice, isCrystalSeries, omitsStructureAndInstallation, warrantyAfterProductChange, defaultWarrantyForProduct } from '../utils/productSeries';
import { productHasCompetitivePrice, PROPOSED_COMPETITIVE_PRICE_LABEL } from '../utils/userTypes';
import {
  QuotationAddon,
  QuotationAddonDraft,
  draftsToQuotationAddons,
  sumQuotationAddons,
  validateQuotationAddonDrafts
} from '../utils/quotationAddons';

interface UserInfo {
  fullName: string;
  email: string;
  phoneNumber: string;
  projectTitle: string;
  address: string;
  userType: 'End User' | 'Reseller' | 'SI/Channel Partner' | 'Low Cost Model Price';
  validity?: string;
  paymentTerms?: string;
  warranty?: string;
  customAddons?: QuotationAddon[];
}

interface UserInfoFormProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (userInfo: UserInfo) => void;
  title: string;
  submitButtonText: string;
  initialData?: UserInfo; // Add support for pre-filled data
  isEditMode?: boolean; // Add edit mode flag
  salesUser?: { email: string; name: string; contactNumber: string; location: string; role?: string; allowedCustomerTypes?: string[] } | null;
  allowedCustomerTypes?: string[]; // For partners: filter which options to show
  customPricing?: {
    enabled: boolean;
    structurePrice: number | null;
    installationPrice: number | null;
  };
  onCustomPricingChange?: (pricing: {
    enabled: boolean;
    structurePrice: number | null;
    installationPrice: number | null;
  }) => void;
  /** When set, custom structure price is hidden (Transparent / Crystal series). */
  selectedProduct?: Product | null;
  /** Multi-product edit: which product is being edited */
  editingProductContext?: {
    productIndex: number;
    productName: string;
    productId: string;
  } | null;
  /** Multi-product edit: optional switcher between products */
  productSwitchOptions?: Array<{
    id: string;
    name: string;
    index: number;
  }>;
  onSwitchProduct?: (productId: string) => void;
}

export const UserInfoForm: React.FC<UserInfoFormProps> = ({
  isOpen,
  onClose,
  onSubmit,
  title,
  submitButtonText,
  initialData,
  isEditMode = false,
  salesUser,
  allowedCustomerTypes,
  customPricing: externalCustomPricing,
  onCustomPricingChange,
  selectedProduct,
  editingProductContext,
  productSwitchOptions,
  onSwitchProduct
}) => {

  const DEFAULT_VALIDITY = '• Offer shall remain valid for period of 30 days from the date of quotation made.\n• The current offer is based on USD=INR 88. Any increase in exchange rate beyond 1% at the time of placement of order will lead to increase in INR price';
  const DEFAULT_PAYMENT_TERMS = '50% Advance at the time of placing order, 40% Before Shipment, 10% At the time of installation';
  const defaultWarranty = defaultWarrantyForProduct(selectedProduct);
  const warrantyProductRef = useRef(selectedProduct);

  const getDefaultUserType = (): 'End User' | 'Reseller' | 'SI/Channel Partner' | 'Low Cost Model Price' => {
    if (initialData?.userType) {
      return initialData.userType;
    }

    const partnerAllowedTypes = allowedCustomerTypes || salesUser?.allowedCustomerTypes || [];
    const isPartner = salesUser?.role === 'partner';
    if (isPartner && partnerAllowedTypes.length > 0) {
      const allOptions = [
        { value: 'End User' as const, internalValue: 'endUser' },
        { value: 'Reseller' as const, internalValue: 'reseller' },
        { value: 'SI/Channel Partner' as const, internalValue: 'siChannel' }
      ];
      const firstAllowed = allOptions.find(opt => partnerAllowedTypes.includes(opt.internalValue));
      return firstAllowed?.value || 'End User';
    }
    return 'End User';
  };

  const mergeInitialDataWithDefaults = (data: UserInfo | undefined): UserInfo => {
    if (!data) {
      return {
        fullName: '',
        email: '',
        phoneNumber: '',
        projectTitle: '',
        address: '',
        userType: getDefaultUserType(),
        validity: DEFAULT_VALIDITY,
        paymentTerms: DEFAULT_PAYMENT_TERMS,
        warranty: defaultWarranty
      };
    }
    return {
      ...data,
      validity: (data.validity?.trim() || '') || DEFAULT_VALIDITY,
      paymentTerms: (data.paymentTerms?.trim() || '') || DEFAULT_PAYMENT_TERMS,
      warranty: (data.warranty && data.warranty.trim())
        ? data.warranty
        : defaultWarranty
    };
  };

  const [formData, setFormData] = useState<UserInfo>(
    mergeInitialDataWithDefaults(initialData)
  );
  const [errors, setErrors] = useState<Partial<Record<keyof UserInfo, string>>>({});
  const [addonRows, setAddonRows] = useState<QuotationAddonDraft[]>(() =>
    (initialData?.customAddons || []).map((addon) => ({
      description: addon.description,
      price: String(addon.price)
    }))
  );
  const [addonError, setAddonError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUserTypeDropdownOpen, setIsUserTypeDropdownOpen] = useState(false);

  const [internalCustomPricingEnabled, setInternalCustomPricingEnabled] = useState(externalCustomPricing?.enabled || false);
  const [internalCustomStructurePrice, setInternalCustomStructurePrice] = useState<number | null>(externalCustomPricing?.structurePrice || null);
  const [internalCustomInstallationPrice, setInternalCustomInstallationPrice] = useState<number | null>(externalCustomPricing?.installationPrice || null);

  const manualStructureAndInstallation = allowsManualStructurePrice(selectedProduct, formData.userType);
  const lowCostGridInstallation = allowsManualInstallationPrice(selectedProduct, formData.userType);
  const installationOnlyCustomPricing = isCrystalSeries(selectedProduct) || lowCostGridInstallation;
  const showCustomPricingFields = !omitsStructureAndInstallation(selectedProduct)
    || lowCostGridInstallation;

  const customPricingEnabled = externalCustomPricing?.enabled ?? internalCustomPricingEnabled;
  const customStructurePrice = externalCustomPricing?.structurePrice ?? internalCustomStructurePrice;
  const customInstallationPrice = externalCustomPricing?.installationPrice ?? internalCustomInstallationPrice;

  const updateCustomPricing = (enabled: boolean, structurePrice: number | null, installationPrice: number | null) => {
    if (onCustomPricingChange) {
      onCustomPricingChange({
        enabled,
        structurePrice,
        installationPrice
      });
    } else {
      setInternalCustomPricingEnabled(enabled);
      setInternalCustomStructurePrice(structurePrice);
      setInternalCustomInstallationPrice(installationPrice);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    if (initialData) {
      setFormData(mergeInitialDataWithDefaults(initialData));
      warrantyProductRef.current = selectedProduct;
      setAddonRows(
        (initialData.customAddons || []).map((addon) => ({
          description: addon.description,
          price: String(addon.price)
        }))
      );
      setAddonError(null);
      return;
    }
    // First open has no saved client details. The form mounted before a product
    // was chosen, so replace the catalog warranty with this product's warranty.
    setFormData(prev => ({
      ...prev,
      validity: prev.validity?.trim() ? prev.validity : DEFAULT_VALIDITY,
      paymentTerms: prev.paymentTerms?.trim() ? prev.paymentTerms : DEFAULT_PAYMENT_TERMS,
      warranty: warrantyAfterProductChange(prev.warranty, warrantyProductRef.current, selectedProduct)
    }));
    warrantyProductRef.current = selectedProduct;
    // Sync when the modal opens (not on every initialData identity change)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // When switching product while editing, only refresh product-level userType — keep client-level fields
  useEffect(() => {
    if (!isOpen || !editingProductContext || !initialData?.userType) return;
    setFormData(prev => ({
      ...prev,
      userType: initialData.userType,
      warranty: warrantyAfterProductChange(prev.warranty, warrantyProductRef.current, selectedProduct)
    }));
    warrantyProductRef.current = selectedProduct;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingProductContext?.productId]);

  const allUserTypeOptions: Array<{ value: 'End User' | 'Reseller' | 'SI/Channel Partner' | 'Low Cost Model Price'; label: string; internalValue: string }> = [
    { value: 'End User', label: 'End User', internalValue: 'endUser' },
    { value: 'Reseller', label: 'Reseller', internalValue: 'reseller' },
    { value: 'SI/Channel Partner', label: 'SI/Channel Partner', internalValue: 'siChannel' },
    ...(productHasCompetitivePrice(selectedProduct)
      ? [{ value: PROPOSED_COMPETITIVE_PRICE_LABEL, label: PROPOSED_COMPETITIVE_PRICE_LABEL, internalValue: 'competitive' }]
      : [])
  ];

  const partnerAllowedTypes = allowedCustomerTypes || salesUser?.allowedCustomerTypes || [];
  const isPartner = salesUser?.role === 'partner';

  const userTypeOptions = React.useMemo(() => {
    if (isPartner && partnerAllowedTypes.length > 0) {

      return allUserTypeOptions.filter(option => partnerAllowedTypes.includes(option.internalValue));
    }

    return allUserTypeOptions;
  }, [isPartner, partnerAllowedTypes, selectedProduct]);

  React.useEffect(() => {
    if (isPartner && partnerAllowedTypes.length > 0) {

      const currentInternalValue = formData.userType === 'End User' ? 'endUser' :
        formData.userType === 'Reseller' ? 'reseller' :
          formData.userType === 'SI/Channel Partner' ? 'siChannel' :
            formData.userType === PROPOSED_COMPETITIVE_PRICE_LABEL ? 'competitive' : null;

      if (currentInternalValue && !partnerAllowedTypes.includes(currentInternalValue)) {
        const firstAllowedOption = userTypeOptions[0];
        if (firstAllowedOption) {
          setFormData(prev => ({ ...prev, userType: firstAllowedOption.value }));
        }
      }
    }
  }, [isPartner, partnerAllowedTypes, userTypeOptions, formData.userType]);

  React.useEffect(() => {
    if (formData.userType === PROPOSED_COMPETITIVE_PRICE_LABEL && !productHasCompetitivePrice(selectedProduct)) {
      setFormData(prev => ({ ...prev, userType: 'End User' }));
    }
  }, [selectedProduct, formData.userType]);

  const validateForm = (): boolean => {
    const newErrors: Partial<Record<keyof UserInfo, string>> = {};

    if (!formData.fullName.trim()) {
      newErrors.fullName = 'Full name is required';
    }

    if (!formData.email.trim()) {
      newErrors.email = 'Email address is required';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
      newErrors.email = 'Please enter a valid email address';
    }

    if (!formData.phoneNumber.trim()) {
      newErrors.phoneNumber = 'Phone number is required';
    } else if (!/^[\+]?[1-9][\d]{0,15}$/.test(formData.phoneNumber.replace(/\s/g, ''))) {
      newErrors.phoneNumber = 'Please enter a valid phone number';
    }

    if (!formData.projectTitle.trim()) {
      newErrors.projectTitle = 'Project title is required';
    }

    if (!formData.address.trim()) {
      newErrors.address = 'Address is required';
    }

    if (!formData.userType) {
      newErrors.userType = 'User type is required';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const addonValidationError = validateQuotationAddonDrafts(addonRows);
    if (!validateForm() || addonValidationError) {
      if (addonValidationError) setAddonError(addonValidationError);
      return;
    }

    const customAddons = draftsToQuotationAddons(addonRows);
    setIsSubmitting(true);

    try {
      await onSubmit({ ...formData, customAddons });

      if (!isEditMode) {

        const defaultUserType = userTypeOptions.length > 0 ? userTypeOptions[0].value : 'End User';
        setFormData({
          fullName: '',
          email: '',
          phoneNumber: '',
          projectTitle: '',
          address: '',
          userType: defaultUserType,
          paymentTerms: '50% Advance at the time of placing order, 40% Before Shipment, 10% At the time of installation',
          warranty: defaultWarrantyForProduct(selectedProduct)
        });
        setAddonRows([]);
      }
      setErrors({});
      setAddonError(null);
    } catch (error) {

    } finally {
      setIsSubmitting(false);
    }
  };

  const handleInputChange = (field: keyof UserInfo, value: string) => {
    setFormData(prev => ({ ...prev, [field]: value }));

    if (errors[field]) {
      setErrors(prev => ({ ...prev, [field]: undefined }));
    }
  };

  const handleUserTypeSelect = (userType: 'End User' | 'Reseller' | 'SI/Channel Partner' | 'Low Cost Model Price') => {
    setFormData(prev => ({ ...prev, userType }));
    setIsUserTypeDropdownOpen(false);
    if (errors.userType) {
      setErrors(prev => ({ ...prev, userType: undefined }));
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md mx-auto my-auto max-h-[95vh] flex flex-col">
        {/* Header */}
        <div className="bg-gradient-to-r from-blue-600 to-blue-800 text-white p-6 rounded-t-xl flex-shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className="p-2 rounded-lg bg-white/20">
                <CheckCircle className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-xl font-semibold">{title}</h2>
                <p className="text-sm text-blue-100">
                  {isEditMode ? 'Update client details and regenerate quotation' : 'Please provide your details to continue'}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="text-white/80 hover:text-white p-2 transition-colors"
              aria-label="Close"
            >
              <X size={24} />
            </button>
          </div>
        </div>

        {/* Scrollable Form Content */}
        <div className="flex-1 overflow-y-auto min-h-0">
          <form onSubmit={handleSubmit} className="p-6 space-y-6">
            {editingProductContext && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">
                  Editing Product {editingProductContext.productIndex + 1}
                </p>
                <p className="text-sm font-semibold text-gray-900 mt-0.5">
                  {editingProductContext.productName}
                </p>
                <p className="text-xs text-gray-600 mt-1">
                  Product-specific fields (User Type, custom structure/installation) apply only to this product.
                </p>
              </div>
            )}

            {productSwitchOptions && productSwitchOptions.length > 1 && onSwitchProduct && (
              <div className="flex flex-wrap gap-2">
                {productSwitchOptions.map((opt) => {
                  const isActive = editingProductContext?.productId === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        if (!isActive) onSwitchProduct(opt.id);
                      }}
                      className={`px-3 py-1.5 text-sm font-medium rounded-lg border transition-colors ${
                        isActive
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-gray-700 border-gray-300 hover:border-blue-400'
                      }`}
                    >
                      Product {opt.index + 1}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Client Name Field */}
            <div>
              <label htmlFor="fullName" className="block text-sm font-semibold text-gray-700 mb-2">
                Client Name <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <User className="h-5 w-5 text-gray-400" />
                </div>
                <input
                  type="text"
                  id="fullName"
                  value={formData.fullName}
                  onChange={(e) => handleInputChange('fullName', e.target.value)}
                  placeholder="Enter client name"
                  className={`w-full pl-10 pr-4 py-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${errors.fullName ? 'border-red-300 bg-red-50' : 'border-gray-300'
                    }`}
                />
              </div>
              {errors.fullName && (
                <p className="mt-1 text-sm text-red-600">{errors.fullName}</p>
              )}
            </div>

            {/* Email Field */}
            <div>
              <label htmlFor="email" className="block text-sm font-semibold text-gray-700 mb-2">
                Email Address <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <Mail className="h-5 w-5 text-gray-400" />
                </div>
                <input
                  type="email"
                  id="email"
                  value={formData.email}
                  onChange={(e) => handleInputChange('email', e.target.value)}
                  placeholder="Enter your email address"
                  className={`w-full pl-10 pr-4 py-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${errors.email ? 'border-red-300 bg-red-50' : 'border-gray-300'
                    }`}
                />
              </div>
              {errors.email && (
                <p className="mt-1 text-sm text-red-600">{errors.email}</p>
              )}
            </div>

            {/* Phone Number Field */}
            <div>
              <label htmlFor="phoneNumber" className="block text-sm font-semibold text-gray-700 mb-2">
                Phone Number <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <Phone className="h-5 w-5 text-gray-400" />
                </div>
                <input
                  type="tel"
                  id="phoneNumber"
                  value={formData.phoneNumber}
                  onChange={(e) => handleInputChange('phoneNumber', e.target.value)}
                  placeholder="Enter your phone number"
                  className={`w-full pl-10 pr-4 py-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${errors.phoneNumber ? 'border-red-300 bg-red-50' : 'border-gray-300'
                    }`}
                />
              </div>
              {errors.phoneNumber && (
                <p className="mt-1 text-sm text-red-600">{errors.phoneNumber}</p>
              )}
            </div>

            {/* Project Title Field */}
            <div>
              <label htmlFor="projectTitle" className="block text-sm font-semibold text-gray-700 mb-2">
                Project Title <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <FileText className="h-5 w-5 text-gray-400" />
                </div>
                <input
                  type="text"
                  id="projectTitle"
                  value={formData.projectTitle}
                  onChange={(e) => handleInputChange('projectTitle', e.target.value)}
                  placeholder="Enter project title"
                  className={`w-full pl-10 pr-4 py-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${errors.projectTitle ? 'border-red-300 bg-red-50' : 'border-gray-300'
                    }`}
                />
              </div>
              {errors.projectTitle && (
                <p className="mt-1 text-sm text-red-600">{errors.projectTitle}</p>
              )}
            </div>

            {/* Address Field */}
            <div>
              <label htmlFor="address" className="block text-sm font-semibold text-gray-700 mb-2">
                Address <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <div className="absolute top-3 left-0 pl-3 flex items-start pointer-events-none">
                  <MapPin className="h-5 w-5 text-gray-400" />
                </div>
                <textarea
                  id="address"
                  value={formData.address}
                  onChange={(e) => handleInputChange('address', e.target.value)}
                  placeholder="Enter address"
                  rows={3}
                  className={`w-full pl-10 pr-4 py-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors resize-none ${errors.address ? 'border-red-300 bg-red-50' : 'border-gray-300'
                    }`}
                />
              </div>
              {errors.address && (
                <p className="mt-1 text-sm text-red-600">{errors.address}</p>
              )}
            </div>

            {/* User Type Field */}
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-2">
                User Type <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setIsUserTypeDropdownOpen(!isUserTypeDropdownOpen)}
                  className={`w-full pl-3 pr-10 py-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors text-left ${errors.userType ? 'border-red-300 bg-red-50' : 'border-gray-300'
                    }`}
                >
                  <span className={formData.userType ? 'text-gray-900' : 'text-gray-500'}>
                    {formData.userType || 'Select user type'}
                  </span>
                  <ChevronDown className="absolute right-3 top-1/2 transform -translate-y-1/2 h-5 w-5 text-gray-400" />
                </button>

                {isUserTypeDropdownOpen && (
                  <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-lg shadow-lg">
                    {userTypeOptions.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => handleUserTypeSelect(option.value)}
                        className="w-full px-3 py-2 text-left hover:bg-gray-100 focus:bg-gray-100 focus:outline-none first:rounded-t-lg last:rounded-b-lg"
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {errors.userType && (
                <p className="mt-1 text-sm text-red-600">{errors.userType}</p>
              )}
            </div>

            {salesUser && (manualStructureAndInstallation || lowCostGridInstallation) && (
              <div className="space-y-4">
                {manualStructureAndInstallation && (
                  <div>
                    <label htmlFor="customStructurePrice" className="block text-sm font-semibold text-gray-700 mb-2">
                      Structure Price (₹)
                    </label>
                    <input
                      type="number"
                      id="customStructurePrice"
                      min="0"
                      step="0.01"
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                      placeholder="Enter structure price"
                      value={customStructurePrice ?? ''}
                      onChange={(e) => {
                        const value = e.target.value === '' ? null : parseFloat(e.target.value);
                        const newValue = value !== null && !isNaN(value) ? value : null;
                        updateCustomPricing(true, newValue, customInstallationPrice);
                      }}
                      disabled={isSubmitting}
                    />
                  </div>
                )}
                <div>
                  <label htmlFor="customInstallationPrice" className="block text-sm font-semibold text-gray-700 mb-2">
                    Installation Price (₹)
                  </label>
                  <input
                    type="number"
                    id="customInstallationPrice"
                    min="0"
                    step="0.01"
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                    placeholder="Enter installation price"
                    value={customInstallationPrice ?? ''}
                    onChange={(e) => {
                      const value = e.target.value === '' ? null : parseFloat(e.target.value);
                      const newValue = value !== null && !isNaN(value) ? value : null;
                        updateCustomPricing(
                          true,
                          (isCrystalSeries(selectedProduct) || omitsStructureAndInstallation(selectedProduct))
                            ? null
                            : customStructurePrice,
                          newValue
                        );
                    }}
                    disabled={isSubmitting}
                  />
                </div>
              </div>
            )}

            {/* Custom Pricing Toggle - Only for sales users */}
            {salesUser && showCustomPricingFields && !lowCostGridInstallation && !manualStructureAndInstallation && (
              <div className="pt-4 border-t border-gray-200">
                <div className="flex items-center justify-between mb-4">
                  <label htmlFor="customPricing" className="flex items-center text-sm font-semibold text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      id="customPricing"
                      checked={customPricingEnabled}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        updateCustomPricing(
                          enabled,
                          installationOnlyCustomPricing ? null : (enabled ? customStructurePrice : null),
                          enabled ? customInstallationPrice : null
                        );
                      }}
                      disabled={isSubmitting}
                      className="w-4 h-4 text-gray-600 border-gray-300 rounded focus:ring-blue-500 mr-3"
                    />
                    <span>
                      {installationOnlyCustomPricing
                        ? 'Do you want to enter custom installation pricing?'
                        : 'Do you want to enter custom structure & installation pricing?'}
                    </span>
                  </label>
                </div>

                {customPricingEnabled && (
                  <div className="space-y-4 pl-7">
                    {!installationOnlyCustomPricing && (
                    <div>
                      <label htmlFor="customStructurePrice" className="block text-sm font-semibold text-gray-700 mb-2">
                        Custom Structure Price (₹)
                      </label>
                      <input
                        type="number"
                        id="customStructurePrice"
                        min="0"
                        step="0.01"
                        className={`w-full px-4 py-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${customPricingEnabled ? 'bg-yellow-50 border-yellow-300' : 'bg-white border-gray-300'
                          }`}
                        placeholder="Enter custom structure price"
                        value={customStructurePrice ?? ''}
                        onChange={(e) => {
                          const value = e.target.value === '' ? null : parseFloat(e.target.value);
                          // Allow 0 as valid value
                          const newValue = value !== null && !isNaN(value) ? value : null;
                          updateCustomPricing(customPricingEnabled, newValue, customInstallationPrice);
                        }}
                        disabled={isSubmitting}
                      />
                    </div>
                    )}

                    <div>
                      <label htmlFor="customInstallationPrice" className="block text-sm font-semibold text-gray-700 mb-2">
                        Custom Installation Price (₹)
                      </label>
                      <input
                        type="number"
                        id="customInstallationPrice"
                        min="0"
                        step="0.01"
                        className={`w-full px-4 py-3 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${customPricingEnabled ? 'bg-yellow-50 border-yellow-300' : 'bg-white border-gray-300'
                          }`}
                        placeholder="Enter custom installation price"
                        value={customInstallationPrice ?? ''}
                        onChange={(e) => {
                          const value = e.target.value === '' ? null : parseFloat(e.target.value);
                          // Allow 0 as valid value
                          const newValue = value !== null && !isNaN(value) ? value : null;
                          updateCustomPricing(
                            customPricingEnabled,
                            installationOnlyCustomPricing ? null : customStructurePrice,
                            newValue
                          );
                        }}
                        disabled={isSubmitting}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {salesUser && (
              <div className="pt-4 border-t border-gray-200">
                <h3 className="text-sm font-semibold text-gray-700 mb-4">Add-ons</h3>
                <div className="space-y-3">
                  {addonRows.map((row, index) => (
                    <div key={`addon-row-${index}`} className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_8.5rem_auto] gap-2 items-start">
                      <div>
                        {index === 0 && (
                          <label className="block text-xs font-semibold text-gray-600 mb-1">Add-on / Description</label>
                        )}
                        <input
                          type="text"
                          value={row.description}
                          onChange={(e) => {
                            const description = e.target.value;
                            setAddonRows((prev) => prev.map((item, itemIndex) => itemIndex === index ? { ...item, description } : item));
                            if (addonError) setAddonError(null);
                          }}
                          placeholder="Controller"
                          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                          disabled={isSubmitting}
                        />
                      </div>
                      <div>
                        {index === 0 && (
                          <label className="block text-xs font-semibold text-gray-600 mb-1">Price (₹)</label>
                        )}
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={row.price}
                          onChange={(e) => {
                            const price = e.target.value;
                            setAddonRows((prev) => prev.map((item, itemIndex) => itemIndex === index ? { ...item, price } : item));
                            if (addonError) setAddonError(null);
                          }}
                          placeholder="25000"
                          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                          disabled={isSubmitting}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => setAddonRows((prev) => prev.filter((_, itemIndex) => itemIndex !== index))}
                        className={`p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors ${index === 0 ? 'sm:mt-5' : ''}`}
                        aria-label="Remove add-on"
                        disabled={isSubmitting}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setAddonRows((prev) => [...prev, { description: '', price: '' }])}
                  className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-blue-600 hover:text-blue-800"
                  disabled={isSubmitting}
                >
                  <Plus className="w-4 h-4" />
                  Add Add-on
                </button>
                {draftsToQuotationAddons(addonRows).length > 0 && (
                  <div className="mt-3 flex justify-between text-sm font-semibold text-gray-800">
                    <span>Add-ons Total</span>
                    <span>₹{sumQuotationAddons(draftsToQuotationAddons(addonRows)).toLocaleString('en-IN')}</span>
                  </div>
                )}
                {addonError && (
                  <p className="mt-2 text-sm text-red-600">{addonError}</p>
                )}
              </div>
            )}

            {/* Terms and Conditions Fields - Only for sales users */}
            {salesUser && (
              <div className="pt-4 border-t border-gray-200">
                <h3 className="text-sm font-semibold text-gray-700 mb-4">Terms & Conditions</h3>

                <div className="space-y-4">
                  <div>
                    <label htmlFor="validity" className="block text-sm font-semibold text-gray-700 mb-2">
                      Validity
                    </label>
                    <textarea
                      id="validity"
                      value={formData.validity || ''}
                      onChange={(e) => handleInputChange('validity', e.target.value)}
                      placeholder="Enter validity terms"
                      rows={3}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors resize-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="paymentTerms" className="block text-sm font-semibold text-gray-700 mb-2">
                      Payment Terms
                    </label>
                    <textarea
                      id="paymentTerms"
                      value={formData.paymentTerms || ''}
                      onChange={(e) => handleInputChange('paymentTerms', e.target.value)}
                      placeholder="Enter payment terms"
                      rows={3}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors resize-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="warranty" className="block text-sm font-semibold text-gray-700 mb-2">
                      Warranty
                    </label>
                    <textarea
                      id="warranty"
                      value={formData.warranty || ''}
                      onChange={(e) => handleInputChange('warranty', e.target.value)}
                      placeholder="Enter warranty details"
                      rows={4}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors resize-none"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full bg-gradient-to-r from-blue-600 to-blue-700 text-white py-3 px-6 rounded-lg font-semibold hover:from-blue-700 hover:to-blue-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <div className="flex items-center justify-center space-x-2">
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  <span>Processing...</span>
                </div>
              ) : (
                submitButtonText
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
