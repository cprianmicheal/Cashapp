import { useEffect } from 'react';
import { Bitcoin, DollarSign } from 'lucide-react';
import { motion } from 'motion/react';

interface CurrencySplashLoaderProps {
  onComplete: () => void;
}

export function CurrencySplashLoader({ onComplete }: CurrencySplashLoaderProps) {
  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const duration = prefersReduced ? 650 : 2400;
    const timer = window.setTimeout(() => {
      onComplete();
    }, duration);
    return () => window.clearTimeout(timer);
  }, [onComplete]);

  return (
    <motion.div
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.02 }}
      transition={{ duration: 0.35, ease: 'easeOut' }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black text-white px-6 overflow-hidden select-none"
      role="status"
      aria-label="Loading CASH – Cash App Loading Program"
    >
      {/* Ambient emerald glow */}
      <div
        className="pointer-events-none absolute w-80 h-80 rounded-full bg-[#00D632]/18 blur-3xl"
        aria-hidden="true"
      />

      <button
        type="button"
        onClick={onComplete}
        className="absolute top-5 right-5 px-3 py-1.5 rounded-xl bg-[#151515] border border-[#222222] text-xs font-medium text-[#A1A1A1] hover:text-white hover:border-[#00D632]/50 transition-colors cursor-pointer"
      >
        Skip
      </button>

      {/* Rolling & Merging Currency Stage */}
      <div className="relative w-72 sm:w-80 h-32 flex items-center justify-center mb-8">
        {/* Subtle horizontal convergence guide */}
        <div
          className="absolute inset-x-6 h-px bg-gradient-to-r from-amber-400/20 via-[#00D632]/40 to-[#00D632]/20"
          aria-hidden="true"
        />

        {/* Left Coin: Bitcoin spinning & rolling inward */}
        <motion.div
          initial={{ x: -115, rotate: -540, scale: 0.9, opacity: 1 }}
          animate={{
            x: [-115, -36, 0, 0],
            rotate: [-540, -120, 0, 0],
            scale: [0.95, 1.05, 0.85, 0],
            opacity: [1, 1, 0.9, 0],
          }}
          transition={{ duration: 1.45, times: [0, 0.55, 0.82, 1], ease: 'easeInOut' }}
          className="absolute flex items-center justify-center w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gradient-to-br from-amber-300 via-amber-500 to-amber-700 border-2 border-amber-200/70 shadow-[0_0_32px_rgba(245,185,66,0.45)]"
        >
          <Bitcoin className="w-8 h-8 sm:w-10 sm:h-10 text-black stroke-[2.4]" />
        </motion.div>

        {/* Right Coin: Dollar spinning & rolling inward */}
        <motion.div
          initial={{ x: 115, rotate: 540, scale: 0.9, opacity: 1 }}
          animate={{
            x: [115, 36, 0, 0],
            rotate: [540, 120, 0, 0],
            scale: [0.95, 1.05, 0.85, 0],
            opacity: [1, 1, 0.9, 0],
          }}
          transition={{ duration: 1.45, times: [0, 0.55, 0.82, 1], ease: 'easeInOut' }}
          className="absolute flex items-center justify-center w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gradient-to-br from-[#2BFF5D] via-[#00D632] to-[#008E21] border-2 border-white/50 shadow-[0_0_34px_rgba(0,214,50,0.5)]"
        >
          <DollarSign className="w-8 h-8 sm:w-10 sm:h-10 text-black stroke-[2.7]" />
        </motion.div>

        {/* Merge Burst Ring */}
        <motion.div
          initial={{ scale: 0.3, opacity: 0 }}
          animate={{ scale: [0.3, 1.45, 1.85], opacity: [0, 0.7, 0] }}
          transition={{ delay: 1.15, duration: 0.75, ease: 'easeOut' }}
          className="absolute w-24 h-24 rounded-full border-2 border-[#00D632]"
          aria-hidden="true"
        />

        {/* Unified Merged CASH Currency Emblem */}
        <motion.div
          initial={{ scale: 0.25, opacity: 0, rotate: -180 }}
          animate={{ scale: [0.25, 1.12, 1], opacity: [0, 1, 1], rotate: [-180, 10, 0] }}
          transition={{ delay: 1.18, duration: 0.65, ease: 'easeOut' }}
          className="relative z-10 w-24 h-24 sm:w-28 sm:h-28 rounded-full bg-[#00D632] flex flex-col items-center justify-center shadow-[0_0_64px_rgba(0,214,50,0.55)] border-2 border-white/30"
        >
          <div className="flex items-center justify-center gap-0.5 text-black">
            <DollarSign className="w-5 h-5 stroke-[2.8]" />
            <Bitcoin className="w-5 h-5 stroke-[2.6]" />
          </div>
          <span className="font-display font-extrabold text-sm sm:text-base tracking-tight text-black mt-0.5">
            CASH
          </span>
        </motion.div>
      </div>

      {/* Brand Title & Progress Bar */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.15 }}
        className="text-center space-y-3 max-w-xs w-full"
      >
        <div>
          <h1 className="font-display text-lg sm:text-xl font-bold tracking-tight text-white">
            Cash App Loading Program
          </h1>
          <p className="text-xs text-[#A1A1A1] mt-1">
            Initializing Dollar, Bitcoin &amp; Transfer ledger...
          </p>
        </div>

        <div className="h-1.5 w-full rounded-full bg-[#151515] border border-[#222222] overflow-hidden">
          <motion.div
            initial={{ width: '0%' }}
            animate={{ width: '100%' }}
            transition={{ duration: 2.25, ease: 'easeInOut' }}
            className="h-full rounded-full bg-[#00D632]"
          />
        </div>
      </motion.div>
    </motion.div>
  );
}
