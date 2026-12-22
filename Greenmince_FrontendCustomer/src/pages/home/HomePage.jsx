import { useState } from 'react';
import { useNavigate } from 'react-router';
import ComboOffersSection from '../../components/home/ComboOffersSection.jsx';
import DailyMealsSection from '../../components/home/DailyMealsSection.jsx';
import HeroSection from '../../components/home/HeroSection.jsx';
import OrderingStatusSection from '../../components/home/OrderingStatusSection.jsx';
import ProductHighlightsSection from '../../components/home/ProductHighlightsSection.jsx';
import CategorySection from '../../components/home/CategorySection.jsx';
import SpecialDaysSection from '../../components/home/SpecialDaysSection.jsx';
import WeeklyPackagesSection from '../../components/home/WeeklyPackagesSection.jsx';

export default function HomePage() {
  const [categorySlug, setCategorySlug] = useState('');
  const navigate = useNavigate();

  return (
    <>
      <HeroSection />
      <OrderingStatusSection />
      <CategorySection
        onSelectCategory={(slug) => {
          setCategorySlug(slug);
          navigate(`/categories/${slug}`);
        }}
      />
      <ProductHighlightsSection
        categorySlug={categorySlug}
        onClearCategory={() => setCategorySlug('')}
      />
      <DailyMealsSection />
      <WeeklyPackagesSection />
      <ComboOffersSection />
      <SpecialDaysSection />
    </>
  );
}
