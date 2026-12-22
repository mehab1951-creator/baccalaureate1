import express from 'express';
import { settings } from '../../config/settings.ts';
import {
  getBlackFridayPromoStatus,
  getEffectivePackagePriceEgp,
  getEffectiveResearchPriceEgp,
  getInteractivePackageStats,
  getInteractiveStudentsCount,
} from '../db.ts';

const router = express.Router();

router.get('/public', (_req, res) => {
  const { packageBuyersCount } = getInteractivePackageStats();
  const promo48h = getBlackFridayPromoStatus();

  res.json({
    platformName: settings.PLATFORM_NAME,
    researchPriceEgp: getEffectiveResearchPriceEgp(),
    regularResearchPriceEgp: settings.RESEARCH_PRICE_EGP,
    serverNowMs: Date.now(),
    blackFridayPromo: promo48h,
    promo48h,
    packagePriceEgp: getEffectivePackagePriceEgp(),
    regularPackagePriceEgp: settings.PACKAGE_PRICE_EGP,
    pptxPrice11To12Egp: promo48h.pptxPrice11To12Egp,
    pptxPrice13To15Egp: promo48h.pptxPrice13To15Egp,
    pptxAddon11To12Egp: promo48h.pptxAddon11To12Egp,
    pptxAddon13To15Egp: promo48h.pptxAddon13To15Egp,
    regularPptxAddon11To12Egp: promo48h.regularPptxAddon11To12Egp,
    regularPptxAddon13To15Egp: promo48h.regularPptxAddon13To15Egp,
    nonSpecializationSubjects: settings.NON_SPECIALIZATION_SUBJECTS,
    packagePromoEnabled: settings.PACKAGE_PROMO_CODES_ACTIVE,
    packagePromoDiscountEgp: settings.PACKAGE_PROMO_DISCOUNT_EGP,
    packageBuyersCount,
    registeredStudentsCount: getInteractiveStudentsCount(),
    vodafoneCashNumber: settings.VODAFONE_CASH_NUMBER,
    instapayHandle: settings.INSTAPAY_HANDLE,
    instapayAlias: settings.INSTAPAY_ALIAS,
    adminWhatsappNumber: settings.ADMIN_WHATSAPP_NUMBER,
    questionsCount: settings.QUESTIONS_COUNT,
    maxGroupStudents: settings.MAX_GROUP_STUDENTS,
    targetWords: settings.TARGET_WORDS,
    minTargetWords: settings.MIN_TARGET_WORDS,
    maxTargetWords: settings.MAX_TARGET_WORDS,
    minPages: settings.MIN_PAGES,
    maxPages: settings.MAX_PAGES,
    commonSubjects: settings.COMMON_SUBJECTS,
    packageMandatorySubjects: settings.PACKAGE_MANDATORY_SUBJECTS,
    baccalaureateTracks: settings.BACCALAUREATE_TRACKS,
  });
});

export default router;
