import React from 'react';
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  CreditCard,
  Landmark,
  ShieldAlert,
  Car,
  AlertTriangle,
  HeartPulse,
  Gauge,
  Truck,
  Activity,
  Building2,
  Stethoscope,
  Sprout,
  Droplets,
  GraduationCap,
  BookOpen,
  Users,
  MapPin,
  Wallet,
  ShoppingCart,
  Package,
  Zap,
  Factory,
  Radio,
  BarChart3
} from 'lucide-react';
import { SEMANTIC_ICON_REGISTRY, resolveSemanticIconId, type VisualIndustryDomain } from '@wondertech/shared';

const LUCIDE_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  DollarSign,
  TrendingUp,
  TrendingDown,
  CreditCard,
  Landmark,
  ShieldAlert,
  Car,
  AlertTriangle,
  HeartPulse,
  Gauge,
  Truck,
  Activity,
  Building2,
  Stethoscope,
  Sprout,
  Droplets,
  GraduationCap,
  BookOpen,
  Users,
  MapPin,
  Wallet,
  ShoppingCart,
  Package,
  Zap,
  Factory,
  Radio,
  BarChart3
};

export interface MetricIconProps {
  /** Either an explicit semantic icon ID (e.g. 'revenue', 'vehicles') or free text to auto-resolve */
  name: string;
  domain?: VisualIndustryDomain;
  className?: string;
  style?: React.CSSProperties;
}

export const MetricIcon: React.FC<MetricIconProps> = ({ name, domain, className = 'w-4 h-4', style }) => {
  const direct = SEMANTIC_ICON_REGISTRY.find((i) => i.id === name);
  const resolvedId = direct ? direct.id : resolveSemanticIconId(name, domain);
  const def = SEMANTIC_ICON_REGISTRY.find((i) => i.id === resolvedId);
  const IconComp = (def && LUCIDE_MAP[def.lucideName]) || BarChart3;
  return <IconComp className={className} style={style} aria-hidden="true" />;
};
