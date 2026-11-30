import React, { useState, useEffect } from 'react';
import { X, Mail, User, Phone, MessageSquare, Package, ChevronDown, MapPin } from 'lucide-react';
import { submitQuoteRequest, QuoteRequest } from '../api/quote';
import { salesAPI } from '../api/sales';
import { clientAPI } from '../api/clients';
import { leadsAPI } from '../api/leads';
import { Product, SalesUser } from '../types';
import QuotationIdGenerator from '../utils/quotationIdGenerator';
import { calculateUserSpecificPrice } from '../utils/pricingCalculator';
import { getProcessorPrice } from '../utils/processorPrices';
import { calculateCentralizedPricing } from '../utils/centralizedPricing';
import {
  addQuotationAddonsToTotal,
  readQuotationAddons,
  sumQuotationAddons
} from '../utils/quotationAddons';
import { applyDiscount, DiscountInfo, getLedDiscountMode, getDiscountUnits, getDiscountUnitLabel, discountForQuotationSave, savedLineDiscountHasOverride, SavedLineDiscount } from '../utils/discountCalculator';
import { getDisplayPower } from '../utils/displayPower';
import { useDisplayConfig } from '../contexts/DisplayConfigContext';
import { allowsManualInstallationPrice, allowsManualStructurePrice, isCrystalSeries, omitsStructureAndInstallation } from '../utils/productSeries';
import { buildExactPricingBreakdownForPdf } from '../utils/exactPricingBreakdownForPdf';
import { OrderQuantityInput } from './OrderQuantityInput';
import { normalizeOrderQuantity } from '../utils/orderQuantity';
import { useQuotationCart, QuotationLineItem } from '../contexts/QuotationCartContext';
import {
  toPersistedLineItems,
  formatQuotationProductLabel,
  sumLineItemGrandTotals,
  repriceCartLineItem,
  toPdfQuotationLineItems,
  toPricingUserTypeCode,
  normalizeDisplayUserType,
  applyLiveMatrixToSingleLineItem,
  buildQuotationAccounting
} from '../utils/quotationLineItems';
import { isCompetitiveUserType, productHasCompetitivePrice, PROPOSED_COMPETITIVE_PRICE_LABEL } from '../utils/userTypes';

interface ProductWithPricing extends Product {
  prices?: {
    cabinet: { endCustomer: number; siChannel: number; reseller: number };
    curveLock?: { endCustomer: number; siChannel: number; reseller: number };
  };
}

function isJumboSeriesProduct(product: ProductWithPricing): boolean {
  return product.category?.toLowerCase().includes('jumbo') ||
    product.id?.toLowerCase().startsWith('jumbo-') ||
    product.name?.toLowerCase().includes('jumbo series');
}

function isModularSeriesProduct(product: ProductWithPricing): boolean {
  return product.category?.toLowerCase().includes('modular') ?? false;
}

function isFixedProduct(product: ProductWithPricing): boolean {
  return product.isFixed || product.category?.toLowerCase().includes('nexa');
}

function isNexaSeriesProduct(product: ProductWithPricing): boolean {
  return product.category?.toLowerCase().includes('nexa') ||
    product.name?.toLowerCase().includes('nexa series') ||
    product.id?.toLowerCase().startsWith('nexa-') ||
    false;
}

const NEXA_ADDON_PRICES: Record<string, number> = {
  'IR Touch': 75000,
  'Floor Mount Stand': 85000
};

function getNexaAddonsWithPrices(product: ProductWithPricing, addons: string[] = []) {
  if (!isNexaSeriesProduct(product)) return [];
  return addons
    .filter(addon => Object.prototype.hasOwnProperty.call(NEXA_ADDON_PRICES, addon))
    .map(name => ({ name, price: NEXA_ADDON_PRICES[name] }));
}

function calculateCorrectTotalPrice(
  product: ProductWithPricing,
  cabinetGrid: { columns: number; rows: number } | null | undefined,
  processor: string | null | undefined,
  userType: string,
  config: { width: number; height: number; unit: string },
  customPricing?: {
    enabled: boolean;
    structurePrice: number | null;
    installationPrice: number | null;
  },
  wireType?: 'gold' | 'copper',
  nexaAddons?: string[],
  orderQuantity?: number,
  customAddons?: unknown
): number {
  const result = calculateCentralizedPricing(
    product,
    cabinetGrid,
    processor,
    userType,
    config,
    customPricing,
    wireType,
    nexaAddons,
    orderQuantity,
    customAddons
  );
  return result.grandTotal;
}

function repriceQuoteLineItems(
  items: QuotationLineItem[],
  fallbackUserTypeCode: string,
  fallbackCustomPricing?: {
    enabled: boolean;
    structurePrice: number | null;
    installationPrice: number | null;
  },
  uiMerge?: {
    type: 'led' | 'controller' | null;
    amount: number;
    formReady: boolean;
    product: Product;
    cabinetGrid: { columns: number; rows: number } | null | undefined;
    config: { width: number; height: number; unit: string };
  } | null
): QuotationLineItem[] {
  const applyUi = !!uiMerge && items.length <= 1;
  return items.map(li => {
    const lineUserType = li.userType
      ? toPricingUserTypeCode(li.userType)
      : fallbackUserTypeCode;
    const lineCustomPricing = li.customPricing
      ? (li.customPricing.enabled ? li.customPricing : undefined)
      : (fallbackCustomPricing?.enabled ? fallbackCustomPricing : undefined);
    const discount = applyUi
      ? discountForQuotationSave(
          li.discount,
          uiMerge!.type,
          uiMerge!.amount,
          uiMerge!.formReady,
          uiMerge!.product,
          uiMerge!.cabinetGrid,
          uiMerge!.config
        )
      : li.discount;
    return repriceCartLineItem(
      {
        ...li,
        discount,
        userType: li.userType || normalizeDisplayUserType(fallbackUserTypeCode),
        customPricing: li.customPricing || (fallbackCustomPricing
          ? {
              enabled: !!fallbackCustomPricing.enabled,
              structurePrice: fallbackCustomPricing.structurePrice ?? null,
              installationPrice: fallbackCustomPricing.installationPrice ?? null
            }
          : { enabled: false, structurePrice: null, installationPrice: null })
      },
      lineUserType,
      lineCustomPricing
    );
  });
}

function quotationDiscountFieldsFromLine(item?: QuotationLineItem | null): {
  discountApplied: boolean;
  discountInfo: {
    type: SavedLineDiscount['discountType'];
    percent: number;
    amount: number;
    amountPerUnit: number;
    numberOfUnits: number;
    ledDiscountMode: string;
  } | null;
} {
  const d = item?.discount;
  if (!savedLineDiscountHasOverride(d)) {
    return { discountApplied: false, discountInfo: null };
  }
  return {
    discountApplied: true,
    discountInfo: {
      type: d!.discountType || (d!.ledOverride ? 'led' : 'controller'),
      percent: d!.discountPercent || 0,
      amount: d!.discountAmount || 0,
      amountPerUnit: d!.discountAmountPerUnit || 0,
      numberOfUnits: d!.numberOfUnits || 0,
      ledDiscountMode: d!.ledDiscountMode || 'none'
    }
  };
}

type QuoteModalProps = {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (message: string) => void;
  existingQuotation?: {
    quotationId: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    message: string;
    userType: 'End User' | 'SI/Channel Partner' | 'Reseller' | 'Low Cost Model Price';
  };
  selectedProduct?: Product;
  config?: {
    width: number;
    height: number;
    unit: string;
  };
  cabinetGrid?: { columns: number; rows: number; totalWidth?: number; totalHeight?: number };
  processor?: string;
  mode?: string;
  userInfo?: {
    fullName: string;
    email: string;
    phoneNumber: string;
    projectTitle?: string;
    address?: string;
    validity?: string;
    paymentTerms?: string;
    warranty?: string;
    userType: 'End User' | 'SI/Channel Partner' | 'Reseller' | 'Low Cost Model Price';
    customAddons?: { description: string; price: number }[];
  };
  customAddons?: { description: string; price: number }[];
  title?: string;
  submitButtonText?: string;
  salesUser?: SalesUser | null;
  userRole?: 'normal' | 'sales' | 'super' | 'super_admin' | 'partner';
  quotationId?: string;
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
  clientId?: string; // Client ID for updating existing client
};

const gcd = (a: number, b: number): number => {
  return b === 0 ? a : gcd(b, a % b);
};

const calculateAspectRatio = (width: number, height: number): string => {
  const divisor = gcd(width, height);
  return `${width / divisor}:${height / divisor}`;
};

const getUserTypeDisplayName = (type: string): string => {
  switch (type) {
    case 'siChannel':
      return 'SI/Channel Partner';
    case 'reseller':
      return 'Reseller';
    case 'competitive':
      return PROPOSED_COMPETITIVE_PRICE_LABEL;
    default:
      return 'End Customer';
  }
};

const getProcessorPriceLocal = (processor: string, userType: string): number => {

  let pdfUserType: 'End User' | 'Reseller' | 'Channel' = 'End User';
  if (userType === 'reseller') {
    pdfUserType = 'Reseller';
  } else if (userType === 'siChannel') {
    pdfUserType = 'Channel';
  }

  return getProcessorPrice(processor, pdfUserType);
};

export const QuoteModal: React.FC<QuoteModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  selectedProduct,
  cabinetGrid,
  processor,
  mode,
  userInfo,
  title,
  submitButtonText,
  existingQuotation,
  salesUser,
  userRole,
  quotationId,
  customPricing: externalCustomPricing,
  onCustomPricingChange,
  config,
  clientId,
  customAddons: customAddonsProp
}) => {
  const { config: globalConfig, updateConfig } = useDisplayConfig();
  const wireType = globalConfig.wireType ?? 'gold';
  const nexaAddons = globalConfig.nexaAddons ?? [];
  const orderQuantity = normalizeOrderQuantity(globalConfig.orderQuantity);
  const quotationAddons = readQuotationAddons(customAddonsProp, userInfo?.customAddons);
  const quotationAddonsTotal = sumQuotationAddons(quotationAddons);
  const { lineItems, clearCart } = useQuotationCart();

  const isSuperAdminUser = userRole === 'super' || userRole === 'super_admin';
  const isPublicUser = !salesUser && !isSuperAdminUser && (!userRole || userRole === 'normal');

  const effectiveTitle = title || (existingQuotation ? 'Edit Quote' : (isPublicUser ? 'Request a Quote' : 'Get a Quote'));
  const effectiveSubmitButtonText = submitButtonText || (existingQuotation ? 'Update Quote' : (isPublicUser ? 'Request Quote' : 'Generate Quotation'));

  const [message, setMessage] = useState(userInfo?.fullName ? '' : (existingQuotation?.message || ''));
  const [customerName, setCustomerName] = useState(userInfo?.fullName || existingQuotation?.customerName || '');
  const [customerEmail, setCustomerEmail] = useState(userInfo?.email || existingQuotation?.customerEmail || '');
  const [customerPhone, setCustomerPhone] = useState(userInfo?.phoneNumber || existingQuotation?.customerPhone || '');
  const [customerLocation, setCustomerLocation] = useState(userInfo?.address || '');
  const [salesPersons, setSalesPersons] = useState<any[]>([]);
  const [selectedSalesPersonId, setSelectedSalesPersonId] = useState<string | null>(null);
  const [loadingSalesPersons, setLoadingSalesPersons] = useState(false);

  type UserTypeDisplay = 'End User' | 'SI/Channel Partner' | 'Reseller' | 'Low Cost Model Price';
  const [selectedUserType, setSelectedUserType] = useState<UserTypeDisplay>(
    isCompetitiveUserType(userInfo?.userType) ? PROPOSED_COMPETITIVE_PRICE_LABEL :
      userInfo?.userType === 'Reseller' ? 'Reseller' :
      userInfo?.userType === 'SI/Channel Partner' ? 'SI/Channel Partner' :
        existingQuotation?.userType ? existingQuotation.userType :
          'End User'
  );
  const manualStructureAndInstallation = allowsManualStructurePrice(selectedProduct, selectedUserType);
  const lowCostGridInstallation = allowsManualInstallationPrice(selectedProduct, selectedUserType);
  const installationOnlyCustomPricing = isCrystalSeries(selectedProduct) || lowCostGridInstallation;
  const showCustomPricingFields = !omitsStructureAndInstallation(selectedProduct)
    || lowCostGridInstallation;

  const allowedCustomerTypes = salesUser?.allowedCustomerTypes || [];
  const isPartner = userRole === 'partner';

  const availableUserTypes: UserTypeDisplay[] = React.useMemo(() => {
    if (isPartner && allowedCustomerTypes.length > 0) {

      const types: UserTypeDisplay[] = [];
      if (allowedCustomerTypes.includes('endUser')) types.push('End User');
      if (allowedCustomerTypes.includes('siChannel')) types.push('SI/Channel Partner');
      if (allowedCustomerTypes.includes('reseller')) types.push('Reseller');
      if (allowedCustomerTypes.includes('competitive') && productHasCompetitivePrice(selectedProduct)) {
        types.push(PROPOSED_COMPETITIVE_PRICE_LABEL);
      }
      return types.length > 0 ? types : ['End User']; // Fallback to End User if empty
    }

    const types: UserTypeDisplay[] = ['End User', 'SI/Channel Partner', 'Reseller'];
    if (productHasCompetitivePrice(selectedProduct)) types.push(PROPOSED_COMPETITIVE_PRICE_LABEL);
    return types;
  }, [isPartner, allowedCustomerTypes, selectedProduct]);

  React.useEffect(() => {
    if (!availableUserTypes.includes(selectedUserType)) {
      setSelectedUserType(availableUserTypes[0]);
    }
  }, [availableUserTypes, selectedUserType]);

  const [discountType, setDiscountType] = useState<'led' | 'controller' | null>(null);
  const [discountPercent, setDiscountPercent] = useState<number>(0);
  const [discountAmountPerUnit, setDiscountAmountPerUnit] = useState<number>(0);
  const [discountFormReady, setDiscountFormReady] = useState(false);
  const discountTouchedRef = React.useRef(false);

  const markDiscountTouched = () => {
    discountTouchedRef.current = true;
    setDiscountFormReady(true);
  };

  React.useEffect(() => {
    if (!isOpen) {
      discountTouchedRef.current = false;
      setDiscountFormReady(false);
      return;
    }
    if (discountTouchedRef.current) {
      setDiscountFormReady(true);
      return;
    }
    const sourceItem = lineItems.length === 1
      ? lineItems[0]
      : null;
    if (!sourceItem && lineItems.length === 0) return;
    const d = sourceItem?.discount;
    if (savedLineDiscountHasOverride(d)) {
      const type = (d!.discountType === 'led' || d!.discountType === 'controller')
        ? d!.discountType
        : (d!.ledOverride ? 'led' : 'controller');
      setDiscountType(type);
      setDiscountAmountPerUnit(
        type === 'led'
          ? (d!.ledOverride?.amountPerUnit ?? d!.discountAmountPerUnit ?? 0)
          : (d!.controllerOverride?.amountPerUnit ?? d!.discountAmountPerUnit ?? 0)
      );
    } else {
      setDiscountType(null);
      setDiscountPercent(0);
      setDiscountAmountPerUnit(0);
    }
    setDiscountFormReady(true);
  }, [isOpen, lineItems]);

  const [internalCustomPricingEnabled, setInternalCustomPricingEnabled] = useState(externalCustomPricing?.enabled || false);
  const [internalCustomStructurePrice, setInternalCustomStructurePrice] = useState<number | null>(externalCustomPricing?.structurePrice || null);
  const [internalCustomInstallationPrice, setInternalCustomInstallationPrice] = useState<number | null>(externalCustomPricing?.installationPrice || null);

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

  const buildCustomPricingObj = () => {
    if (!customPricingEnabled) return undefined;
    const hasValues = installationOnlyCustomPricing && !lowCostGridInstallation
      ? customInstallationPrice !== null
      : customStructurePrice !== null || customInstallationPrice !== null;
    if (!hasValues) return undefined;
    return {
      enabled: true as const,
      structurePrice: (isCrystalSeries(selectedProduct) || omitsStructureAndInstallation(selectedProduct))
        ? null
        : customStructurePrice,
      installationPrice: customInstallationPrice
    };
  };

  React.useEffect(() => {
    if (userInfo) {
      setCustomerName(userInfo.fullName);
      setCustomerEmail(userInfo.email);
      setCustomerPhone(userInfo.phoneNumber);
      setCustomerLocation(userInfo.address || '');
      setSelectedUserType(userInfo.userType);
    }
  }, [userInfo]);

  useEffect(() => {
    if ((userRole === 'super' || userRole === 'super_admin') && isOpen) {
      const loadSalesPersons = async () => {
        try {
          setLoadingSalesPersons(true);
          const response = await salesAPI.getSalesPersons();
          const persons = response.salesPersons || [];
          setSalesPersons(persons);

          if (salesUser?._id) {
            const currentUserId = salesUser._id.toString();
            setSelectedSalesPersonId(currentUserId);

          } else if (persons.length > 0) {
            const firstPersonId = persons[0]._id?.toString();
            setSelectedSalesPersonId(firstPersonId);

          }
        } catch (error) {

        } finally {
          setLoadingSalesPersons(false);
        }
      };
      loadSalesPersons();
    }
  }, [userRole, isOpen, salesUser]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  if (!isOpen) return null;

  const getUserType = (): 'endUser' | 'reseller' | 'siChannel' | 'competitive' => {
    switch (selectedUserType) {
      case 'Reseller':
        return 'reseller';
      case 'SI/Channel Partner':
        return 'siChannel';
      case PROPOSED_COMPETITIVE_PRICE_LABEL:
        return 'competitive';
      case 'End User':
      default:
        return 'endUser';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!selectedProduct) {
      alert('Please select a product');
      return;
    }

    if (!customerName || customerName.trim() === '') {
      alert('Please enter your name');
      return;
    }

    if (!customerEmail || customerEmail.trim() === '') {
      alert('Please enter your email address');
      return;
    }

    if (!customerPhone || customerPhone.trim() === '') {
      alert('Please enter your phone number');
      return;
    }

    if (!selectedUserType) {
      alert('Please select a user type');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(customerEmail)) {
      alert('Please enter a valid email address');
      return;
    }

    setIsSubmitting(true);

    try {
      const userType = getUserType();

      const quoteData: QuoteRequest = {

        productName: selectedProduct.name,
        customerName: customerName.trim(),
        customerEmail: customerEmail.trim(),
        customerPhone: customerPhone.trim(),
        customerLocation: customerLocation.trim() || undefined,
        message: message.trim() || 'No additional message provided',
        userTypeDisplayName: getUserTypeDisplayName(getUserType()),

        product: {

          id: selectedProduct.id,
          name: selectedProduct.name,
          category: selectedProduct.category,

          pixelPitch: selectedProduct.pixelPitch,
          resolution: selectedProduct.resolution,
          cabinetDimensions: selectedProduct.cabinetDimensions,

          moduleDimensions: selectedProduct.moduleDimensions,
          moduleResolution: selectedProduct.moduleResolution,
          moduleQuantity: selectedProduct.moduleQuantity,

          pixelDensity: selectedProduct.pixelDensity,
          brightness: selectedProduct.brightness,
          refreshRate: selectedProduct.refreshRate,
          environment: selectedProduct.environment,
          maxPowerConsumption: cabinetGrid ? getDisplayPower(selectedProduct, cabinetGrid).maxPower : selectedProduct.maxPowerConsumption,
          avgPowerConsumption: cabinetGrid ? getDisplayPower(selectedProduct, cabinetGrid).avgPower : selectedProduct.avgPowerConsumption,
          weightPerCabinet: selectedProduct.weightPerCabinet,

          userType: userType
        },
        cabinetGrid: cabinetGrid,
        displaySize: selectedProduct.cabinetDimensions && cabinetGrid ? {
          width: (cabinetGrid.totalWidth ?? selectedProduct.cabinetDimensions.width * cabinetGrid.columns) / 1000,
          height: (cabinetGrid.totalHeight ?? selectedProduct.cabinetDimensions.height * cabinetGrid.rows) / 1000
        } : undefined,
        aspectRatio: selectedProduct.resolution ?
          calculateAspectRatio(selectedProduct.resolution.width, selectedProduct.resolution.height) : undefined,

        processor: processor,
        mode: mode,

        userType: userType,

      };

      if (existingQuotation) {

        const configForCalc = config || { width: 2400, height: 1010, unit: 'mm' };

        const customPricingObj = buildCustomPricingObj();

        const pricingForUpdate = calculateCentralizedPricing(
          selectedProduct as any,
          cabinetGrid,
          processor,
          userType,
          configForCalc,
          customPricingObj,
          selectedProduct && isModularSeriesProduct(selectedProduct as any) ? wireType : undefined,
          nexaAddons,
          orderQuantity
        );

        if (!pricingForUpdate.isAvailable) {
          alert('❌ Price is not available for this product configuration. Please contact sales for pricing information.');
          setIsSubmitting(false);
          return;
        }

        const isSuperAdminUpdate = userRole === 'super' || userRole === 'super_admin';
        const uiMerge = isSuperAdminUpdate
          ? {
              type: discountType,
              amount: discountAmountPerUnit,
              formReady: discountFormReady,
              product: selectedProduct,
              cabinetGrid,
              config: configForCalc
            }
          : null;

        const linesWithLiveMatrix = applyLiveMatrixToSingleLineItem(lineItems, configForCalc, cabinetGrid);
        const effectiveLineItems = linesWithLiveMatrix.length > 0
          ? repriceQuoteLineItems(linesWithLiveMatrix, userType, customPricingObj, uiMerge)
          : [];

        const persistedLineItems = effectiveLineItems.length > 0
          ? toPersistedLineItems(effectiveLineItems)
          : toPersistedLineItems([
              repriceCartLineItem(
                {
                  id: 'current',
                  configurationKey: 'current',
                  product: selectedProduct,
                  config: {
                    width: configForCalc.width,
                    height: configForCalc.height,
                    aspectRatio: null,
                    unit: (configForCalc.unit as 'mm' | 'm' | 'ft') || 'mm'
                  },
                  cabinetGrid: {
                    columns: cabinetGrid?.columns || 1,
                    rows: cabinetGrid?.rows || 1,
                    totalWidth: (cabinetGrid as any)?.totalWidth || configForCalc.width,
                    totalHeight: (cabinetGrid as any)?.totalHeight || configForCalc.height
                  },
                  processor: processor || null,
                  mode: mode || null,
                  wireType: selectedProduct && isModularSeriesProduct(selectedProduct as any) ? wireType : undefined,
                  nexaAddons,
                  selectedCabinetSize: globalConfig.selectedCabinetSize,
                  orderQuantity,
                  unitPricingSnapshot: pricingForUpdate,
                  discount: uiMerge
                    ? discountForQuotationSave(
                        undefined,
                        uiMerge.type,
                        uiMerge.amount,
                        uiMerge.formReady,
                        uiMerge.product,
                        uiMerge.cabinetGrid,
                        uiMerge.config
                      )
                    : undefined
                },
                userType,
                customPricingObj
              )
            ]);

        const primaryUpdateItem = effectiveLineItems.length === 1 ? effectiveLineItems[0] : null;
        const primaryUpdatePricing = primaryUpdateItem?.unitPricingSnapshot
          || (persistedLineItems.length === 1 ? persistedLineItems[0].pricing as typeof pricingForUpdate : undefined)
          || pricingForUpdate;
        const appliedAddons = primaryUpdatePricing.appliedAddons;
        const accounting = buildQuotationAccounting(persistedLineItems, quotationAddons);
        const updateGrandTotal = accounting.grandTotal;
        const updateDiscountMeta = quotationDiscountFieldsFromLine(
          primaryUpdateItem || (effectiveLineItems.length <= 1 ? {
            discount: persistedLineItems[0]?.discount
          } as QuotationLineItem : null)
        );
        const quotationProductName = formatQuotationProductLabel(
          effectiveLineItems.length > 0 ? effectiveLineItems : [{ product: selectedProduct } as any]
        );

        const breakdown = { ...accounting.breakdown, gstRate: 18, customPricing: customPricingObj };

        const updateData = {
          customerName: customerName.trim(),
          customerEmail: customerEmail.trim(),
          customerPhone: customerPhone.trim(),
          message: message.trim(),
          productName: quotationProductName,
          userType: userType,
          userTypeDisplayName: getUserTypeDisplayName(getUserType()),
          totalPrice: updateGrandTotal,
          originalTotalPrice: accounting.originalTotal,

          exactPricingBreakdown: breakdown,

          originalPricingBreakdown: accounting.originalBreakdown,

          exactProductSpecs: {
            productName: selectedProduct.name,
            category: selectedProduct.category,
            pixelPitch: selectedProduct.pixelPitch,
            resolution: selectedProduct.resolution,
            cabinetDimensions: selectedProduct.cabinetDimensions,
            displaySize: {
              width: (cabinetGrid?.totalWidth ?? configForCalc.width) / 1000,
              height: (cabinetGrid?.totalHeight ?? configForCalc.height) / 1000
            },
            aspectRatio: calculateAspectRatio(selectedProduct.resolution.width, selectedProduct.resolution.height),
            processor: processor,
            mode: mode,
            cabinetGrid: cabinetGrid
          },

          quotationData: {
            userInfo: {
              fullName: customerName,
              email: customerEmail,
              phoneNumber: customerPhone,
              userType: getUserType(),
              projectTitle: userInfo?.projectTitle || '',
              address: customerLocation.trim() || userInfo?.address || '',
              validity: userInfo?.validity || undefined,
              paymentTerms: userInfo?.paymentTerms || undefined,
              warranty: userInfo?.warranty || undefined
            },
            config: configForCalc,
            cabinetGrid: cabinetGrid,
            processor: processor,
            mode: mode,
            customPricing: customPricingObj,
            orderQuantity,
            lineItems: persistedLineItems,
            itemCount: persistedLineItems.length,
            wireType: selectedProduct && isModularSeriesProduct(selectedProduct as any) ? wireType : undefined,
            nexaAddons: appliedAddons.map(addon => addon.name),
            nexaAddonsWithPrices: appliedAddons,
            customAddons: quotationAddons,
            updatedAt: new Date().toISOString(),
            discountApplied: updateDiscountMeta.discountApplied || effectiveLineItems.some(li => savedLineDiscountHasOverride(li.discount)),
            discountInfo: updateDiscountMeta.discountInfo
          }
        };

        // Update existing client or create/find new client when updating quotation
        let finalClientId: string | undefined = clientId; // Use existing clientId if provided
        try {
          const clientData = {
            name: customerName.trim(),
            email: customerEmail.trim(),
            phone: customerPhone.trim(),
            projectTitle: userInfo?.projectTitle || '',
            location: customerLocation.trim() || userInfo?.address || '',
            company: '',
            notes: message.trim() || ''
          };

          if (clientId) {
            // Update existing client
            const updateResponse = await clientAPI.updateClient(clientId, clientData);
            if (updateResponse.success && updateResponse.client) {
              finalClientId = updateResponse.client._id;
              console.log('✅ Client updated:', updateResponse.client._id);
            }
          } else {
            // Create or find new client
            const clientResponse = await clientAPI.findOrCreateClient(clientData);
            if (clientResponse.success && clientResponse.client) {
              finalClientId = clientResponse.client._id;
              console.log('✅ Client created/found for update:', clientResponse.client._id);
            }
          }
        } catch (clientError: any) {
          console.error('⚠️ Failed to update/create client during update:', clientError);
          // Continue with quotation update even if client update fails
        }

        // Generate PDF for update
        try {
          const { generateConfigurationPdf } = await import('../utils/docxGenerator');

          // Prepare data for PDF generation
          // We need to construct the full objects expected by the generator
          const currentType = getUserType();
          const pdfUserType = currentType === 'siChannel' ? 'Channel' :
            (currentType === 'reseller' ? 'Reseller' :
              currentType === 'competitive' ? PROPOSED_COMPETITIVE_PRICE_LABEL : 'End User');

          // Calculate aspect ratio for PDF if not present in config
          const aspectRatio = calculateAspectRatio(selectedProduct.resolution.width, selectedProduct.resolution.height);

          const configForPdf = {
            ...configForCalc,
            aspectRatio: aspectRatio,
            unit: configForCalc.unit as "mm" | "m" | "ft"
          };

          // Use the breakdown we already calculated
          const exactPricingBreakdownForPdf = buildExactPricingBreakdownForPdf(breakdown, {
            customPricing: customPricingObj,
            appliedAddonsFallback: (breakdown as any).appliedAddons,
            logContext: `QuoteModal update PDF (quotationId=${existingQuotation.quotationId})`
          }) ?? {
            unitPrice: breakdown.unitPrice,
            quantity: breakdown.quantity,
            subtotal: breakdown.productSubtotal,
            gstAmount: breakdown.productGST,
            processorPrice: breakdown.processorPrice,
            processorGst: breakdown.processorGST,
            grandTotal: breakdown.grandTotal,
            discount: (breakdown as any).discount,
            addonsCost: (breakdown as any).addonsCost,
            addonsGST: (breakdown as any).addonsGST,
            addonsTotal: (breakdown as any).addonsTotal,
            appliedAddons: (breakdown as any).appliedAddons
          };

          const pdfLineItems = persistedLineItems.length > 0
            ? toPdfQuotationLineItems(persistedLineItems)
            : undefined;

          const pdfBlob = await generateConfigurationPdf(
            configForPdf,
            selectedProduct,
            (cabinetGrid || { columns: 1, rows: 1 }) as any,
            processor,
            mode,
            {
              fullName: customerName.trim(),
              email: customerEmail.trim(),
              phoneNumber: customerPhone.trim(),
              projectTitle: userInfo?.projectTitle || '',
              address: customerLocation.trim() || userInfo?.address || '',
              userType: pdfUserType,
              validity: userInfo?.validity,
              paymentTerms: userInfo?.paymentTerms,
              warranty: userInfo?.warranty
            },
            salesUser,
            existingQuotation.quotationId,
            customPricingObj,
            exactPricingBreakdownForPdf,
            selectedProduct && isModularSeriesProduct(selectedProduct as any) ? wireType : undefined,
            nexaAddons,
            orderQuantity,
            pdfLineItems
          );

          // Convert blob to base64
          const pdfBase64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const base64String = (reader.result as string).split(',')[1];
              resolve(base64String);
            };
            reader.onerror = reject;
            reader.readAsDataURL(pdfBlob);
          });

          // Add pdfBase64 to updateData
          (updateData as any).pdfBase64 = pdfBase64;
          console.log('✅ Generated PDF for update, size:', pdfBase64.length);

        } catch (pdfError) {
          console.error('⚠️ Failed to generate PDF during update:', pdfError);
          // Continue with update even if PDF generation fails, but log it
          alert('Warning: Failed to regenerate PDF. The quotation data will be updated but the PDF file might remain unchanged.');
        }

        // Add clientId to update data if available

        if (finalClientId) {
          (updateData as any).clientId = finalClientId;
        }

        await salesAPI.updateQuotation(existingQuotation.quotationId, updateData);

        clearCart();
        onSubmit(message.trim());

        setTimeout(() => {
          setIsSubmitting(false);
          setIsSubmitted(true);
          onClose();
        }, 1500);

        return;
      }

      let finalQuotationId = quotationId;
      const isSuperAdmin = userRole === 'super' || userRole === 'super_admin';
      const isPublicRequest = !salesUser && !isSuperAdmin && (!userRole || userRole === 'normal');

      if (!isPublicRequest) {
        if (isSuperAdmin && !salesUser && !selectedSalesPersonId) {
          alert('Please select a sales person to assign this quotation to');
          setIsSubmitting(false);
          return;
        }

        if ((salesUser || isSuperAdmin) && !quotationId) {

          const nameForId = isSuperAdmin && selectedSalesPersonId
            ? salesPersons.find(p => p._id === selectedSalesPersonId)?.name || salesUser?.name
            : salesUser?.name;
          if (nameForId) {
            finalQuotationId = await QuotationIdGenerator.generateQuotationId(nameForId);

          } else {
            alert('Unable to generate quotation ID - missing sales person name');
            setIsSubmitting(false);
            return;
          }
        }
      }

      let finalSalesUserId: string | undefined;
      let finalSalesUserName: string | undefined;

      if (isSuperAdmin) {

        if (selectedSalesPersonId) {

          const selectedPerson = salesPersons.find(p => {

            const personId = p._id?.toString();
            const selectedId = selectedSalesPersonId?.toString();
            return personId === selectedId;
          });

          if (selectedPerson) {

            finalSalesUserId = selectedPerson._id?.toString();
            finalSalesUserName = selectedPerson.name;

          } else {

            finalSalesUserId = salesUser?._id;
            finalSalesUserName = salesUser?.name;

          }
        } else {

          finalSalesUserId = salesUser?._id?.toString();
          finalSalesUserName = salesUser?.name;

        }
      } else {

        finalSalesUserId = salesUser?._id?.toString();
        finalSalesUserName = salesUser?.name;

      }

      const shouldGenerateQuotation = isPublicRequest || ((salesUser || isSuperAdmin) && finalQuotationId && finalSalesUserId && finalSalesUserName);

      if (shouldGenerateQuotation) {
        let exactQuotationData: any = null;

        try {

          const comprehensiveProductDetails = {

            productId: selectedProduct.id,
            productName: selectedProduct.name,
            category: selectedProduct.category,

            price: selectedProduct.price,
            resellerPrice: selectedProduct.resellerPrice,
            siChannelPrice: selectedProduct.siChannelPrice,
            prices: selectedProduct.prices,

            pixelPitch: selectedProduct.pixelPitch,
            resolution: selectedProduct.resolution,
            cabinetDimensions: selectedProduct.cabinetDimensions,
            moduleDimensions: selectedProduct.moduleDimensions,
            moduleResolution: selectedProduct.moduleResolution,
            moduleQuantity: selectedProduct.moduleQuantity,

            pixelDensity: selectedProduct.pixelDensity,
            brightness: selectedProduct.brightness,
            refreshRate: selectedProduct.refreshRate,
            environment: selectedProduct.environment,
            maxPowerConsumption: cabinetGrid ? getDisplayPower(selectedProduct, cabinetGrid).maxPower : selectedProduct.maxPowerConsumption,
            avgPowerConsumption: cabinetGrid ? getDisplayPower(selectedProduct, cabinetGrid).avgPower : selectedProduct.avgPowerConsumption,
            weightPerCabinet: selectedProduct.weightPerCabinet,

            cabinetGrid: cabinetGrid,
            displaySize: selectedProduct.cabinetDimensions && cabinetGrid ? {
              width: (cabinetGrid.totalWidth ?? selectedProduct.cabinetDimensions.width * cabinetGrid.columns) / 1000,
              height: (cabinetGrid.totalHeight ?? selectedProduct.cabinetDimensions.height * cabinetGrid.rows) / 1000
            } : undefined,
            aspectRatio: selectedProduct.resolution ?
              calculateAspectRatio(selectedProduct.resolution.width, selectedProduct.resolution.height) : undefined,
            processor: processor,
            mode: mode,

            userType: userType,
            userTypeDisplayName: getUserTypeDisplayName(userType),

            generatedAt: new Date().toISOString()
          };

          const configForCalc = config || { width: 2400, height: 1010, unit: 'mm' };

          const customPricingObj = buildCustomPricingObj();

          const correctTotalPrice = calculateCorrectTotalPrice(
            selectedProduct,
            cabinetGrid,
            processor,
            userType,
            configForCalc,
            customPricingObj,
            selectedProduct && isModularSeriesProduct(selectedProduct as any) ? wireType : undefined,
            nexaAddons,
            orderQuantity
          );

          const pricingResult = calculateCentralizedPricing(
            selectedProduct,
            cabinetGrid,
            processor,
            userType,
            configForCalc,
            customPricingObj,
            selectedProduct && isModularSeriesProduct(selectedProduct as any) ? wireType : undefined,
            nexaAddons,
            orderQuantity
          );

          if (!pricingResult.isAvailable) {
            alert('❌ Price is not available for this product configuration. Please contact sales for pricing information.');
            return;
          }

          let finalPricingResult = pricingResult;
          let finalTotalPrice = correctTotalPrice;
          let discountInfo: DiscountInfo | null = null;

          const configForDiscount = config || { width: 2400, height: 1010, unit: 'mm' };
          const uiMerge = isSuperAdmin
            ? {
                type: discountType,
                amount: discountAmountPerUnit,
                formReady: discountFormReady,
                product: selectedProduct,
                cabinetGrid,
                config: configForDiscount
              }
            : null;

          const linesWithLiveMatrix = applyLiveMatrixToSingleLineItem(lineItems, configForDiscount, cabinetGrid);
          const effectiveLineItems = linesWithLiveMatrix.length > 0
            ? repriceQuoteLineItems(linesWithLiveMatrix, userType, customPricingObj, uiMerge)
            : [];

          const multiItemTotal = effectiveLineItems.length > 1
            ? sumLineItemGrandTotals(effectiveLineItems)
            : null;

          const primaryPricedItem = effectiveLineItems.length === 1 ? effectiveLineItems[0] : null;
          if (primaryPricedItem?.unitPricingSnapshot?.isAvailable) {
            finalPricingResult = primaryPricedItem.unitPricingSnapshot;
            finalTotalPrice = primaryPricedItem.unitPricingSnapshot.grandTotal;
            const lineDiscount = primaryPricedItem.discount;
            if (savedLineDiscountHasOverride(lineDiscount)) {
              discountInfo = {
                discountType: (lineDiscount!.discountType as DiscountInfo['discountType']) || 'led',
                discountPercent: 0,
                discountAmountPerUnit: lineDiscount!.discountAmountPerUnit || 0,
                numberOfUnits: lineDiscount!.numberOfUnits || 0,
                ledDiscountMode: (lineDiscount!.ledDiscountMode as DiscountInfo['ledDiscountMode']) || 'none'
              };
            }
          } else if (isSuperAdmin && discountType === 'led' && discountAmountPerUnit > 0 && effectiveLineItems.length <= 1) {
            const ledMode = getLedDiscountMode(selectedProduct);
            const units = getDiscountUnits(selectedProduct, cabinetGrid, configForDiscount);
            discountInfo = {
              discountType: 'led',
              discountPercent: 0,
              discountAmountPerUnit,
              numberOfUnits: units,
              ledDiscountMode: ledMode
            };

            const discountedResult = applyDiscount(pricingResult, discountInfo);
            finalPricingResult = discountedResult;
            finalTotalPrice = discountedResult.grandTotal;
          } else if (isSuperAdmin && discountType === 'controller' && discountAmountPerUnit > 0 && effectiveLineItems.length <= 1) {
            discountInfo = {
              discountType: 'controller',
              discountPercent: 0,
              discountAmountPerUnit,
              numberOfUnits: 1,
              ledDiscountMode: 'none'
            };

            const discountedResult = applyDiscount(pricingResult, discountInfo);
            finalPricingResult = discountedResult;
            finalTotalPrice = discountedResult.grandTotal;
          }

          if (multiItemTotal != null) {
            finalTotalPrice = addQuotationAddonsToTotal(multiItemTotal, quotationAddonsTotal);
          } else if (primaryPricedItem?.unitPricingSnapshot?.isAvailable) {
            finalTotalPrice = addQuotationAddonsToTotal(
              Number(primaryPricedItem.unitPricingSnapshot.grandTotal) || 0,
              quotationAddonsTotal
            );
          }

          const persistedLineItems = effectiveLineItems.length > 0
            ? toPersistedLineItems(effectiveLineItems)
            : toPersistedLineItems([{
                id: 'current',
                configurationKey: 'current',
                product: selectedProduct,
                config: {
                  width: configForCalc.width,
                  height: configForCalc.height,
                  aspectRatio: null,
                  unit: (configForCalc.unit as 'mm' | 'm' | 'ft') || 'mm'
                },
                cabinetGrid: {
                  columns: cabinetGrid?.columns || 1,
                  rows: cabinetGrid?.rows || 1,
                  totalWidth: (cabinetGrid as any)?.totalWidth || configForCalc.width,
                  totalHeight: (cabinetGrid as any)?.totalHeight || configForCalc.height
                },
                processor: processor || null,
                mode: mode || null,
                wireType: selectedProduct && isModularSeriesProduct(selectedProduct as any) ? wireType : undefined,
                nexaAddons,
                selectedCabinetSize: globalConfig.selectedCabinetSize,
                orderQuantity,
                unitPricingSnapshot: finalPricingResult,
                discount: discountInfo
                  ? discountForQuotationSave(
                      undefined,
                      discountInfo.discountType,
                      discountInfo.discountAmountPerUnit,
                      true,
                      selectedProduct,
                      cabinetGrid,
                      configForDiscount
                    )
                  : undefined
              }]);

          if (discountInfo && persistedLineItems.length === 1 && 'discountAmount' in finalPricingResult) {
            const discounted = finalPricingResult as any;
            const existingLineDiscount = persistedLineItems[0].discount;
            const keptLed = existingLineDiscount?.ledOverride?.amountPerUnit
              ? existingLineDiscount.ledOverride
              : (discountInfo.discountType === 'led'
                  ? {
                      amountPerUnit: discountInfo.discountAmountPerUnit,
                      numberOfUnits: discountInfo.numberOfUnits,
                      ledDiscountMode: discountInfo.ledDiscountMode
                    }
                  : undefined);
            const keptController = existingLineDiscount?.controllerOverride?.amountPerUnit
              ? existingLineDiscount.controllerOverride
              : (discountInfo.discountType === 'controller'
                  ? { amountPerUnit: discountInfo.discountAmountPerUnit }
                  : undefined);
            persistedLineItems[0].discount = {
              discountType: keptLed ? 'led' : (keptController ? 'controller' : discountInfo.discountType || undefined),
              discountPercent: discountInfo.discountPercent,
              discountAmountPerUnit: keptLed?.amountPerUnit || keptController?.amountPerUnit || discountInfo.discountAmountPerUnit,
              numberOfUnits: keptLed ? (keptLed.numberOfUnits || discountInfo.numberOfUnits) : discountInfo.numberOfUnits,
              ledDiscountMode: keptLed?.ledDiscountMode || discountInfo.ledDiscountMode,
              originalProductTotal: discounted.originalProductTotal,
              originalProcessorTotal: discounted.originalProcessorTotal,
              originalGrandTotal: discounted.originalGrandTotal,
              discountedProductTotal: discounted.discountedProductTotal,
              discountedProcessorTotal: discounted.discountedProcessorTotal,
              discountedGrandTotal: discounted.grandTotal,
              discountAmount: discounted.discountAmount,
              ...(keptLed ? { ledOverride: keptLed } : {}),
              ...(keptController ? { controllerOverride: keptController } : {})
            };
            if (persistedLineItems[0].pricing) {
              persistedLineItems[0].pricing = {
                ...persistedLineItems[0].pricing,
                unitPrice: discounted.unitPrice,
                productSubtotal: discounted.productSubtotal,
                productTotal: discounted.productTotal,
                processorPrice: discounted.processorPrice,
                processorTotal: discounted.processorTotal,
                grandTotal: discounted.grandTotal
              };
            }
          }

          const accounting = buildQuotationAccounting(persistedLineItems, quotationAddons);
          finalTotalPrice = accounting.grandTotal;

          const quotationProductName = formatQuotationProductLabel(
            effectiveLineItems.length > 0 ? effectiveLineItems : [{ product: selectedProduct } as any]
          );

          exactQuotationData = {

            quotationId: finalQuotationId,
            customerName: customerName.trim(),
            customerEmail: customerEmail.trim(),
            customerPhone: customerPhone.trim(),
            productName: quotationProductName,
            message: message.trim() || 'No additional message provided',
            userType: userType,
            userTypeDisplayName: getUserTypeDisplayName(userType),
            totalPrice: finalTotalPrice,  // CRITICAL: Grand Total with GST (and discount if applied) - matches PDF exactly
            originalTotalPrice: accounting.originalTotal,

            salesUserId: finalSalesUserId,
            salesUserName: finalSalesUserName,

            exactPricingBreakdown: {
              ...accounting.breakdown,
              ...(persistedLineItems.length > 1 ? {} : {
              unitPrice: finalPricingResult.unitPrice,
              quantity: finalPricingResult.quantity,
              orderQuantity: finalPricingResult.orderQuantity ?? orderQuantity,
              unitGrandTotal: finalPricingResult.unitGrandTotal,
              subtotal: finalPricingResult.productSubtotal,
              gstRate: 18,
              gstAmount: finalPricingResult.productGST,
              processorPrice: finalPricingResult.processorPrice,
              processorGst: finalPricingResult.processorGST,
              grandTotal: finalTotalPrice, // Use finalTotalPrice which includes discount if applied
              lineItemCount: persistedLineItems.length,

              customPricing: buildCustomPricingObj(),

              addonsCost: finalPricingResult.addonsCost,
              addonsGST: finalPricingResult.addonsGST,
              addonsTotal: finalPricingResult.addonsTotal,
              appliedAddons: finalPricingResult.appliedAddons,
              customAddons: quotationAddons,
              customAddonsTotal: quotationAddonsTotal,
              customAddonsIncludedInGrandTotal: true,

              structureCost: finalPricingResult.structureCost,
              structureGST: finalPricingResult.structureGST,
              structureTotal: finalPricingResult.structureTotal,
              installationCost: finalPricingResult.installationCost,
              installationGST: finalPricingResult.installationGST,
              installationTotal: finalPricingResult.installationTotal,

              discount: primaryPricedItem?.discount || (discountInfo ? {
                discountType: discountInfo.discountType,
                discountPercent: discountInfo.discountPercent,
                discountAmountPerUnit: discountInfo.discountAmountPerUnit,
                numberOfUnits: discountInfo.numberOfUnits,
                ledDiscountMode: discountInfo.ledDiscountMode,
                ...(discountInfo.discountType === 'led'
                  ? {
                      ledOverride: {
                        amountPerUnit: discountInfo.discountAmountPerUnit,
                        numberOfUnits: discountInfo.numberOfUnits,
                        ledDiscountMode: discountInfo.ledDiscountMode
                      }
                    }
                  : { controllerOverride: { amountPerUnit: discountInfo.discountAmountPerUnit } }),

                originalProductTotal: 'originalProductTotal' in finalPricingResult ? finalPricingResult.originalProductTotal : finalPricingResult.productTotal,
                originalProcessorTotal: 'originalProcessorTotal' in finalPricingResult ? finalPricingResult.originalProcessorTotal : finalPricingResult.processorTotal,
                originalGrandTotal: 'originalGrandTotal' in finalPricingResult ? finalPricingResult.originalGrandTotal : correctTotalPrice,

                discountedProductTotal: 'discountedProductTotal' in finalPricingResult ? finalPricingResult.discountedProductTotal : finalPricingResult.productTotal,
                discountedProcessorTotal: 'discountedProcessorTotal' in finalPricingResult ? finalPricingResult.discountedProcessorTotal : finalPricingResult.processorTotal,
                discountedGrandTotal: finalTotalPrice,
                discountAmount: 'discountAmount' in finalPricingResult ? finalPricingResult.discountAmount : 0
              } : undefined)
              }),
              grandTotal: accounting.grandTotal
            },

            originalPricingBreakdown: persistedLineItems.length > 1
              ? accounting.originalBreakdown : {
              unitPrice: pricingResult.unitPrice,
              quantity: pricingResult.quantity,
              orderQuantity: pricingResult.orderQuantity,
              unitGrandTotal: pricingResult.unitGrandTotal,
              subtotal: pricingResult.productSubtotal,
              gstRate: 18,
              gstAmount: pricingResult.productGST,
              processorPrice: pricingResult.processorPrice,
              processorGst: pricingResult.processorGST,
              structureCost: pricingResult.structureCost,
              structureGST: pricingResult.structureGST,
              structureTotal: pricingResult.structureTotal,
              installationCost: pricingResult.installationCost,
              installationGST: pricingResult.installationGST,
              installationTotal: pricingResult.installationTotal,
              addonsCost: pricingResult.addonsCost,
              addonsGST: pricingResult.addonsGST,
              addonsTotal: pricingResult.addonsTotal,
              appliedAddons: pricingResult.appliedAddons,
              customAddons: quotationAddons,
              customAddonsTotal: quotationAddonsTotal,
              customAddonsIncludedInGrandTotal: true,
              grandTotal: accounting.originalTotal
            },

            discountType: discountInfo?.discountType || null,
            discountPercent: discountInfo?.discountPercent || 0,
            discountAmountPerUnit: discountInfo?.discountAmountPerUnit || 0,
            numberOfUnits: discountInfo?.numberOfUnits || 0,
            ledDiscountMode: discountInfo?.ledDiscountMode || 'none',

            exactProductSpecs: {
              productName: selectedProduct.name,
              category: selectedProduct.category,
              pixelPitch: selectedProduct.pixelPitch,
              resolution: selectedProduct.resolution,
              cabinetDimensions: selectedProduct.cabinetDimensions,
              displaySize: selectedProduct.cabinetDimensions && cabinetGrid ? {
                width: (cabinetGrid.totalWidth ?? selectedProduct.cabinetDimensions.width * cabinetGrid.columns) / 1000,
                height: (cabinetGrid.totalHeight ?? selectedProduct.cabinetDimensions.height * cabinetGrid.rows) / 1000
              } : undefined,
              aspectRatio: selectedProduct.resolution ?
                calculateAspectRatio(selectedProduct.resolution.width, selectedProduct.resolution.height) : undefined,
              processor: processor,
              mode: mode,
              cabinetGrid: cabinetGrid
            },

            productDetails: comprehensiveProductDetails,

            customPricing: buildCustomPricingObj(),

            quotationData: {
              userInfo: {
                fullName: customerName,
                email: customerEmail,
                phoneNumber: customerPhone,
                userType: userType,

                projectTitle: userInfo?.projectTitle || '',
                address: customerLocation.trim() || userInfo?.address || '',
                validity: userInfo?.validity || undefined,
                paymentTerms: userInfo?.paymentTerms || undefined,
                warranty: userInfo?.warranty || undefined
              },
              config: configForCalc, // Also save config for reference
              cabinetGrid: cabinetGrid,
              processor: processor,
              mode: mode,
              orderQuantity,
              lineItems: persistedLineItems,
              itemCount: persistedLineItems.length,
              customPricing: buildCustomPricingObj(),
              wireType: selectedProduct && isModularSeriesProduct(selectedProduct as any) ? wireType : undefined,
              nexaAddons: pricingResult.appliedAddons.map(addon => addon.name),
              nexaAddonsWithPrices: pricingResult.appliedAddons,
              customAddons: quotationAddons,
              // Store discount state in quotationData so SalesPersonDetailsModal
              // can correctly detect and manage discounts applied at creation time
              discountApplied: !!(discountInfo || effectiveLineItems.some(li => savedLineDiscountHasOverride(li.discount))),
              discountInfo: discountInfo ? {
                type: discountInfo.discountType,
                percent: discountInfo.discountPercent || 0,
                amount: 'discountAmount' in finalPricingResult ? (finalPricingResult as any).discountAmount : 0,
                amountPerUnit: discountInfo.discountAmountPerUnit,
                numberOfUnits: discountInfo.numberOfUnits,
                ledDiscountMode: discountInfo.ledDiscountMode || 'none'
              } : (quotationDiscountFieldsFromLine(primaryPricedItem).discountInfo)
            },

            createdAt: new Date().toISOString()
          };

          // Create or find client before saving quotation (Skip for public requests as backend handles it)
          let clientId: string | undefined;
          if (!isPublicRequest) {
            try {
              const clientData = {
                name: customerName.trim(),
                email: customerEmail.trim(),
                phone: customerPhone.trim(),
                projectTitle: userInfo?.projectTitle || '',
                location: customerLocation.trim() || userInfo?.address || '',
                company: '', // Can be added to userInfo form later if needed
                notes: message.trim() || ''
              };

              const clientResponse = await clientAPI.findOrCreateClient(clientData);
              if (clientResponse.success && clientResponse.client) {
                clientId = clientResponse.client._id;
                console.log('✅ Client created/found:', clientResponse.client._id);
              }
            } catch (clientError: any) {
              console.error('⚠️ Failed to create/find client:', clientError);
              // Continue with quotation save even if client creation fails
            }
          }

          // Add clientId to quotation data if available
          if (clientId) {
            exactQuotationData.clientId = clientId;
          }

          if (isPublicRequest) {
            // Public Request Submission
            await leadsAPI.createPublicLead({
              customerName,
              customerEmail,
              customerPhone,
              customerProject: userInfo?.projectTitle || '',
              customerLocation: customerLocation.trim() || userInfo?.address || '',
              message,
              productName: selectedProduct.name,
              productDetails: exactQuotationData.productDetails
            });
            alert('Quote request submitted successfully! Our team will contact you shortly.');
          } else {
            // Internal Sales Submission
            const saveResult = await salesAPI.saveQuotation(exactQuotationData);
            if (saveResult?.success) {
              clearCart();
            }
            alert('Quotation saved successfully to database!');
          }

        } catch (dbError: any) {

          if (dbError.message && dbError.message.includes('already exists') && !isPublicRequest) {

            try {
              const fallbackQuotationId = QuotationIdGenerator.generateFallbackQuotationId(
                isSuperAdmin && selectedSalesPersonId
                  ? salesPersons.find(p => p._id === selectedSalesPersonId)?.name || salesUser?.name || 'Admin'
                  : salesUser?.name || 'Admin'
              );

              const fallbackQuotationData = {
                ...exactQuotationData,
                quotationId: fallbackQuotationId
              };

              const fallbackResult = await salesAPI.saveQuotation(fallbackQuotationData);

              alert('Quotation saved successfully to database with fallback ID!');

            } catch (fallbackError: any) {

              alert(`Failed to save quotation to database: ${fallbackError.message}`);
            }
          } else {

            alert(`Failed to save quotation to database: ${dbError.message}`);
          }
        }

      }

      try {
        const result = await submitQuoteRequest(quoteData);

      } catch (externalError) {

      }

      if (onSubmit) {
        onSubmit(message);
      }
      setIsSubmitted(true);

      setTimeout(() => {
        setMessage('');
        setCustomerName('');
        setCustomerEmail('');
        setCustomerPhone('');
        setCustomerLocation('');
        setIsSubmitted(false);
        onClose();
      }, 10000);
    } catch (error) {

      alert('Failed to submit quote request. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className={`${isOpen ? 'fixed inset-0 bg-black/60 backdrop-blur-sm z-50' : ''}`}>
      <div className={`${isOpen ? 'bg-white w-full h-full flex flex-col' : 'w-full'}`}>
        {/* Header */}
        <div className="bg-black text-white p-8 border-b border-white/20 flex-shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className="p-2 bg-white/20 rounded-lg">
                <Mail className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-3xl font-bold">{effectiveTitle}</h2>
                <p className="text-gray-200 text-base">{existingQuotation ? 'Update your quotation details' : 'Request pricing for your LED display configuration'}</p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-2 hover:bg-white/20 rounded-lg transition-colors"
              disabled={isSubmitting}
            >
              <X size={24} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {!isSubmitted ? (
            <form onSubmit={handleSubmit} className={`${isOpen ? 'p-8 max-w-7xl mx-auto pb-20' : 'p-6'}`}>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-12">
                {/* Left Column - Contact Information */}
                <div className="space-y-8">
                  <div>
                    <h3 className="flex items-center text-2xl font-semibold text-gray-900 mb-8">
                      <User className="w-7 h-7 mr-3 text-black" />
                      Contact Information
                    </h3>
                    <div className="space-y-6">
                      <div>
                        <label htmlFor="customerName" className="block text-base font-medium text-gray-700 mb-3">
                          Full Name <span className="text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <input
                            type="text"
                            id="customerName"
                            className="w-full pl-12 pr-4 py-4 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all"
                            placeholder="Enter your full name"
                            value={customerName}
                            onChange={(e) => setCustomerName(e.target.value)}
                            disabled={isSubmitting}
                            required
                          />
                          <User className="absolute left-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400" />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="customerEmail" className="block text-base font-medium text-gray-700 mb-3">
                          Email Address <span className="text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <input
                            type="email"
                            id="customerEmail"
                            className="w-full pl-12 pr-4 py-4 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all"
                            placeholder="Enter your email address"
                            value={customerEmail}
                            onChange={(e) => setCustomerEmail(e.target.value)}
                            disabled={isSubmitting}
                            required
                          />
                          <Mail className="absolute left-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400" />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="customerPhone" className="block text-base font-medium text-gray-700 mb-3">
                          Phone Number <span className="text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <input
                            type="tel"
                            id="customerPhone"
                            className="w-full pl-12 pr-4 py-4 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all"
                            placeholder="Enter your phone number"
                            value={customerPhone}
                            onChange={(e) => setCustomerPhone(e.target.value)}
                            disabled={isSubmitting}
                            required
                          />
                          <Phone className="absolute left-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400" />
                        </div>
                      </div>

                      {/* Location Field */}
                      <div>
                        <label htmlFor="customerLocation" className="block text-base font-medium text-gray-700 mb-3">
                          Location
                        </label>
                        <div className="relative">
                          <input
                            type="text"
                            id="customerLocation"
                            className="w-full pl-12 pr-4 py-4 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all"
                            placeholder="Enter your city or location"
                            value={customerLocation}
                            onChange={(e) => setCustomerLocation(e.target.value)}
                            disabled={isSubmitting}
                          />
                          <MapPin className="absolute left-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400" />
                        </div>
                      </div>

                      {/* User Type Field */}
                      <div>
                        <label htmlFor="userType" className="block text-base font-medium text-gray-700 mb-3">
                          User Type <span className="text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <select
                            id="userType"
                            className="w-full pl-12 pr-4 py-4 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all appearance-none bg-white"
                            value={selectedUserType}
                            onChange={(e) => {
                              const newUserType = e.target.value as UserTypeDisplay;
                              setSelectedUserType(newUserType);
                            }}
                            disabled={isSubmitting}
                            required
                          >
                            {availableUserTypes.map(type => (
                              <option key={type} value={type}>{type}</option>
                            ))}
                          </select>
                          <User className="absolute left-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400" />
                          <ChevronDown className="absolute right-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400 pointer-events-none" />
                        </div>
                      </div>

                      {/* Sales Person Dropdown for Super Admin */}
                      {(userRole === 'super' || userRole === 'super_admin') && (
                        <div>
                          <label htmlFor="salesPerson" className="block text-base font-medium text-gray-700 mb-3">
                            Assign to Sales Person <span className="text-red-500">*</span>
                          </label>
                          <div className="relative">
                            {loadingSalesPersons ? (
                              <div className="w-full pl-12 pr-4 py-4 border border-gray-300 rounded-xl shadow-sm text-base bg-gray-50">
                                Loading sales persons...
                              </div>
                            ) : (
                              <>
                                <select
                                  id="salesPerson"
                                  className="w-full pl-12 pr-4 py-4 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all appearance-none bg-white"
                                  value={selectedSalesPersonId || ''}
                                  onChange={(e) => {
                                    const newId = e.target.value;
                                    setSelectedSalesPersonId(newId);
                                  }}
                                  disabled={isSubmitting || loadingSalesPersons}
                                  required
                                >
                                  {salesPersons.length === 0 ? (
                                    <option value="">No sales persons available</option>
                                  ) : (
                                    salesPersons.map((person) => {

                                      const personId = person._id?.toString() || person._id;
                                      return (
                                        <option key={personId} value={personId}>
                                          {person.name} ({person.email})
                                        </option>
                                      );
                                    })
                                  )}
                                </select>
                                <User className="absolute left-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400" />
                                <ChevronDown className="absolute right-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400 pointer-events-none" />
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Discount Section for Super Admin */}
                      {(userRole === 'super' || userRole === 'super_admin') && (
                        <div className="pt-4 border-t border-gray-200">
                          <h3 className="text-base font-semibold text-gray-700 mb-3">Discount (Super User Only)</h3>

                          {/* Discount Type Radio Buttons */}
                          <div className="mb-4">
                            <label className="block text-sm font-medium text-gray-700 mb-2">
                              Apply Discount To:
                            </label>
                            <div className="space-y-2">
                              <label className="flex items-center">
                                <input
                                  type="radio"
                                  name="discountType"
                                  value="led"
                                  checked={discountType === 'led'}
                                  onChange={() => { markDiscountTouched(); setDiscountType('led'); }}
                                  disabled={isSubmitting}
                                  className="w-4 h-4 text-gray-600 border-gray-300 focus:ring-gray-500 mr-2"
                                />
                                <span className="text-sm text-gray-700">Discount on LED Screen Price</span>
                              </label>
                              <label className="flex items-center">
                                <input
                                  type="radio"
                                  name="discountType"
                                  value="controller"
                                  checked={discountType === 'controller'}
                                  onChange={() => { markDiscountTouched(); setDiscountType('controller'); }}
                                  disabled={isSubmitting}
                                  className="w-4 h-4 text-gray-600 border-gray-300 focus:ring-gray-500 mr-2"
                                />
                                <span className="text-sm text-gray-700">Discount on Controller Price</span>
                              </label>
                              <label className="flex items-center">
                                <input
                                  type="radio"
                                  name="discountType"
                                  value=""
                                  checked={discountType === null}
                                  onChange={() => { markDiscountTouched(); setDiscountType(null); }}
                                  disabled={isSubmitting}
                                  className="w-4 h-4 text-gray-600 border-gray-300 focus:ring-gray-500 mr-2"
                                />
                                <span className="text-sm text-gray-700">No Discount</span>
                              </label>
                            </div>
                          </div>

                          {/* LED Discount — product-type-aware amount input */}
                          {discountType === 'led' && selectedProduct && (() => {
                            const ledMode = getLedDiscountMode(selectedProduct);
                            const configForDiscount = config || { width: 2400, height: 1010, unit: 'mm' };
                            const units = getDiscountUnits(selectedProduct, cabinetGrid, configForDiscount);
                            const unitLabel = getDiscountUnitLabel(selectedProduct);
                            const totalDiscount = Math.round((discountAmountPerUnit * units) * 100) / 100;

                            if (ledMode === 'none') {
                              return (
                                <div className="p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
                                  <p className="text-sm text-yellow-700 font-medium">
                                    ⚠️ No discount available for Jumbo / Digital Standee products.
                                  </p>
                                </div>
                              );
                            }

                            return (
                              <div className="space-y-3">
                                <div>
                                  <label htmlFor="discountAmountPerUnit" className="block text-sm font-medium text-gray-700 mb-2">
                                    Override unit price (₹ {unitLabel})
                                  </label>
                                  <input
                                    type="number"
                                    id="discountAmountPerUnit"
                                    min="0"
                                    step="1"
                                    value={discountAmountPerUnit || ''}
                                    onChange={(e) => {
                                      const value = parseFloat(e.target.value) || 0;
                                      markDiscountTouched();
                                      setDiscountAmountPerUnit(Math.max(0, value));
                                    }}
                                    disabled={isSubmitting}
                                    placeholder={`Enter replacement ₹ ${unitLabel}`}
                                    className="w-full pl-4 pr-4 py-2 border border-gray-300 rounded-lg shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base"
                                  />
                                </div>
                                <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg space-y-1">
                                  <div className="flex justify-between text-sm">
                                    <span className="text-gray-600">
                                      {ledMode === 'per_cabinet' ? 'Total Cabinets:' : 'Total Sq Ft:'}
                                    </span>
                                    <span className="font-medium text-gray-900">
                                      {ledMode === 'per_cabinet' ? Math.round(units) : units}
                                    </span>
                                  </div>
                                  <div className="flex justify-between text-sm">
                                    <span className="text-gray-600">Amount {unitLabel}:</span>
                                    <span className="font-medium text-gray-900">₹{discountAmountPerUnit.toLocaleString('en-IN')}</span>
                                  </div>
                                  <div className="flex justify-between text-sm font-semibold border-t border-blue-300 pt-1">
                                    <span className="text-blue-700">New LED subtotal:</span>
                                    <span className="text-blue-700">₹{totalDiscount.toLocaleString('en-IN')}</span>
                                  </div>
                                </div>
                              </div>
                            );
                          })()}

                          {/* Controller Discount — override price input */}
                          {discountType === 'controller' && (
                            <div className="space-y-3">
                              <div>
                                <label htmlFor="controllerOverride" className="block text-sm font-medium text-gray-700 mb-2">
                                  Override Controller Price (₹)
                                </label>
                                <input
                                  type="number"
                                  id="controllerOverride"
                                  min="0"
                                  step="1"
                                  value={discountAmountPerUnit || ''}
                                  onChange={(e) => {
                                    const value = parseFloat(e.target.value) || 0;
                                    markDiscountTouched();
                                    setDiscountAmountPerUnit(Math.max(0, value));
                                  }}
                                  disabled={isSubmitting}
                                  placeholder="Enter new controller price"
                                  className="w-full pl-4 pr-4 py-2 border border-gray-300 rounded-lg shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base"
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {(salesUser || userRole === 'super' || userRole === 'super_admin') && (manualStructureAndInstallation || lowCostGridInstallation) && (
                        <div className="pt-4 border-t border-gray-200 space-y-4">
                          {manualStructureAndInstallation && (
                            <div>
                              <label htmlFor="customStructurePrice" className="block text-sm font-medium text-gray-700 mb-2">
                                Structure Price (₹)
                              </label>
                              <input
                                type="number"
                                id="customStructurePrice"
                                min="0"
                                step="0.01"
                                className="w-full px-4 py-3 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base"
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
                            <label htmlFor="customInstallationPrice" className="block text-sm font-medium text-gray-700 mb-2">
                              Installation Price (₹)
                            </label>
                            <input
                              type="number"
                              id="customInstallationPrice"
                              min="0"
                              step="0.01"
                              className="w-full px-4 py-3 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base"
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

                      {/* Custom Pricing Toggle */}
                      {(salesUser || userRole === 'super' || userRole === 'super_admin') && showCustomPricingFields && !lowCostGridInstallation && !manualStructureAndInstallation && (
                        <div className="pt-4 border-t border-gray-200">
                          <div className="flex items-center justify-between mb-4">
                            <label htmlFor="customPricing" className="flex items-center text-base font-medium text-gray-700 cursor-pointer">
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
                                className="w-5 h-5 text-gray-600 border-gray-300 rounded focus:ring-gray-500 mr-3"
                              />
                              <span>
                                {installationOnlyCustomPricing
                                  ? 'Do you want to enter custom installation pricing?'
                                  : 'Do you want to enter custom structure & installation pricing?'}
                              </span>
                            </label>
                          </div>

                          {customPricingEnabled && (
                            <div className="space-y-4 pl-8">
                              {!installationOnlyCustomPricing && (
                              <div>
                                <label htmlFor="customStructurePrice" className="block text-sm font-medium text-gray-700 mb-2">
                                  Custom Structure Price (₹)
                                </label>
                                <input
                                  type="number"
                                  id="customStructurePrice"
                                  min="0"
                                  step="0.01"
                                  className={`w-full px-4 py-3 border rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all ${customPricingEnabled ? 'bg-yellow-50 border-yellow-300' : 'bg-white border-gray-300'
                                    }`}
                                  placeholder="Enter custom structure price"
                                  value={customStructurePrice ?? ''}
                                  onChange={(e) => {
                                    const value = e.target.value === '' ? null : parseFloat(e.target.value);
                                    const newValue = value && !isNaN(value) ? value : null;
                                    updateCustomPricing(customPricingEnabled, newValue, customInstallationPrice);
                                  }}
                                  disabled={isSubmitting}
                                />
                              </div>
                              )}

                              <div>
                                <label htmlFor="customInstallationPrice" className="block text-sm font-medium text-gray-700 mb-2">
                                  Custom Installation Price (₹)
                                </label>
                                <input
                                  type="number"
                                  id="customInstallationPrice"
                                  min="0"
                                  step="0.01"
                                  className={`w-full px-4 py-3 border rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all ${customPricingEnabled ? 'bg-yellow-50 border-yellow-300' : 'bg-white border-gray-300'
                                    }`}
                                  placeholder="Enter custom installation price"
                                  value={customInstallationPrice ?? ''}
                                  onChange={(e) => {
                                    const value = e.target.value === '' ? null : parseFloat(e.target.value);
                                    const newValue = value && !isNaN(value) ? value : null;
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
                    </div>
                  </div>

                  {/* Additional Message */}
                  <div>
                    <label htmlFor="message" className="flex items-center text-base font-medium text-gray-700 mb-3">
                      <MessageSquare className="w-5 h-5 mr-2 text-black" />
                      Additional Message (Optional)
                    </label>
                    <textarea
                      id="message"
                      rows={5}
                      className="w-full px-4 py-4 border border-gray-300 rounded-xl shadow-sm focus:ring-2 focus:ring-gray-500 focus:border-gray-500 text-base transition-all resize-none"
                      placeholder="Please provide any additional details about your requirements..."
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      disabled={isSubmitting}
                    />
                  </div>
                </div>

                {/* Right Column - Product Details */}
                <div className="space-y-8">
                  {selectedProduct && (
                    <div>
                      <h3 className="flex items-center text-2xl font-semibold text-gray-900 mb-8">
                        <Package className="w-7 h-7 mr-3 text-black" />
                        Product Details
                      </h3>
                      <div className="bg-gradient-to-br from-gray-50 to-blue-50 p-6 rounded-xl border border-gray-100">
                        <div className="space-y-4">
                          <div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-sm">
                            <span className="text-sm font-medium text-gray-600">Product:</span>
                            <span className="font-semibold text-gray-900 text-sm">{selectedProduct.name}</span>
                          </div>

                          {selectedProduct.pixelPitch && (
                            <div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-sm">
                              <span className="text-sm font-medium text-gray-600">Pixel Pitch:</span>
                              <span className="font-semibold text-gray-900 text-sm">{selectedProduct.pixelPitch} mm</span>
                            </div>
                          )}

                          {selectedProduct.resolution && (
                            <div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-sm">
                              <span className="text-sm font-medium text-gray-600">Resolution:</span>
                              <span className="font-semibold text-gray-900 text-sm">{selectedProduct.resolution.width} × {selectedProduct.resolution.height} px</span>
                            </div>
                          )}

                          {cabinetGrid && (
                            <div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-sm">
                              <span className="text-sm font-medium text-gray-600">Cabinet Grid:</span>
                              <span className="font-semibold text-gray-900 text-sm">{cabinetGrid.columns} × {cabinetGrid.rows}</span>
                            </div>
                          )}

                          {processor && (
                            <div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-sm">
                              <span className="text-sm font-medium text-gray-600">Processor:</span>
                              <span className="font-semibold text-gray-900 text-sm">{processor}</span>
                            </div>
                          )}

                          {mode && (
                            <div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-sm">
                              <span className="text-sm font-medium text-gray-600">Mode:</span>
                              <span className="font-semibold text-gray-900 text-sm">{mode}</span>
                            </div>
                          )}

                          <div className="p-4 bg-white rounded-lg shadow-sm">
                            <OrderQuantityInput
                              value={orderQuantity}
                              onChange={(qty) => updateConfig({ orderQuantity: qty })}
                            />
                          </div>

                        </div>
                      </div>
                    </div>
                  )}

                  {/* Pricing Section - Commented out for future use */}
                  {/* {getPriceForUserType() && (
                    <div>
                      <h3 className="flex items-center text-2xl font-semibold text-gray-900 mb-8">
                        <CreditCard className="w-7 h-7 mr-3 text-black" />
                        Pricing Estimate
                      </h3>
                      <div className="bg-gradient-to-br from-green-50 to-emerald-50 p-6 rounded-xl border border-green-100">
                        <div className="space-y-4">
                          <div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-sm">
                            <span className="text-sm font-medium text-gray-600">Product Price:</span>
                            <span className="font-semibold text-gray-900 text-sm">₹{getPriceForUserType()?.toLocaleString('en-IN')}</span>
                          </div>
                          {processor && (
                            <div className="flex items-center justify-between p-4 bg-white rounded-lg shadow-sm">
                              <span className="text-sm font-medium text-gray-600">Processor Price:</span>
                              <span className="font-semibold text-gray-900 text-sm">₹{getProcessorPrice(processor, getUserType()).toLocaleString('en-IN')}</span>
                            </div>
                          )}
                          {totalPrice && (
                            <div className="flex items-center justify-between p-4 bg-black text-white rounded-lg">
                              <span className="font-semibold text-base">Total Estimate:</span>
                              <span className="font-bold text-xl">₹{totalPrice.toLocaleString('en-IN')}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )} */}
                </div>
              </div>

              {/* Submit Button */}
              <div className="mt-12 flex justify-center">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={`px-16 py-6 rounded-2xl font-bold text-white transition-all text-xl flex items-center space-x-4 shadow-2xl border-2 border-gray-800 ${isSubmitting
                    ? 'bg-gray-400 cursor-not-allowed'
                    : 'bg-gradient-to-r from-gray-900 to-black hover:from-black hover:to-gray-900 hover:shadow-2xl transform hover:-translate-y-1 hover:scale-105'
                    }`}
                >
                  {isSubmitting ? (
                    <>
                      <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white"></div>
                      <span>Submitting...</span>
                    </>
                  ) : (
                    <>
                      <Mail size={18} />
                      <span>{effectiveSubmitButtonText}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          ) : (
            <div className="p-12 text-center max-w-4xl mx-auto">
              <div className="mx-auto w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mb-6">
                <svg className="w-10 h-10 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <h3 className="text-2xl font-semibold text-gray-900 mb-3">Quote Request Submitted!</h3>
              <p className="text-gray-600 mb-8 text-lg">Thank you for your interest. Our team will contact you shortly with a detailed quote.</p>
              <button
                onClick={onClose}
                className="px-8 py-3 bg-black text-white rounded-lg hover:bg-gray-800 transition-colors text-base"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
