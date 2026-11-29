import { useEffect, useState } from 'react';
import { StyleSheet, TouchableOpacity, View, ActivityIndicator, ScrollView, Image, BackHandler, Platform, StatusBar, useWindowDimensions } from 'react-native';
import { Text, TextInput, Alert } from '@app-rennesvtc/shared/i18n';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import { VEHICLE_CATEGORIES, theme, computeTrajetSimplePrice, applyEventSurcharge, whatsappUrl, themedStyles, detectTransport, TRANSPORT_LABELS } from '@app-rennesvtc/shared';
import { getDistanceKm } from '../lib/directions';
import { autocompleteAddress, getPlaceLocation } from '../lib/places';
import AddressAutocomplete from './AddressAutocomplete';
import HomeView from './HomeView';
import { DateField, TimeField } from '../DateTimeFields';

const STATUS_LABELS = {
  pending: "En attente d'un chauffeur...",
  dispatched: "En attente d'un chauffeur...",
  accepted: 'Un chauffeur a accepte votre course',
};

const PAYMENT_METHODS = [
  { value: 'carte_a_bord', label: 'CB a bord', icon: 'wallet' },
  { value: 'especes', label: 'Especes', icon: 'cash' },
];

const HOME_KEY = 'home_address';
// Destinations des raccourcis de l'accueil ; « Domicile » est memorise par le client.
const SHORTCUT_QUERIES = { airport: 'Aéroport Rennes Bretagne', station: 'Gare de Rennes' };

function parseDateTime(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null;
  const [day, month, year] = dateStr.split('/').map((n) => parseInt(n, 10));
  const [hour, minute] = timeStr.split(':').map((n) => parseInt(n, 10));
  if (!day || !month || !year || isNaN(hour) || isNaN(minute)) return undefined; // invalide
  return new Date(year, month - 1, day, hour, minute);
}

const SERVICE_TYPES = [
  { value: 'trajet_simple', label: 'Trajet simple', icon: 'pin' },
  { value: 'mise_a_disposition', label: 'Mise a disposition', icon: 'clock' },
  { value: 'forfait', label: 'Forfait', icon: 'tag' },
  { value: 'devis', label: 'Demander un devis', icon: 'mail' },
];

function SegmentedChoice({ options, value, onChange }) {
  return (
    <View style={styles.choiceRow}>
      {options.map((o) => (
        <TouchableOpacity
          key={o.value}
          style={[styles.choiceOption, value === o.value && styles.choiceOptionSelected]}
          onPress={() => onChange(o.value)}
        >
          {o.icon ? <Icon name={o.icon} color={value === o.value ? 'g' : 'm'} size={22} style={styles.choiceIcon} /> : null}
          <Text style={[value === o.value ? styles.choiceTextSelected : styles.choiceText, { textAlign: 'center' }]}>{o.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function VehicleChoice({ value, onChange, photos }) {
  return (
    <View style={styles.choiceRow}>
      {VEHICLE_CATEGORIES.map((o) => (
        <TouchableOpacity
          key={o.value}
          style={[styles.vehicleOption, value === o.value && styles.choiceOptionSelected]}
          onPress={() => onChange(o.value)}
        >
          {photos[o.value] ? (
            <Image source={{ uri: photos[o.value] }} style={styles.vehiclePhoto} resizeMode="cover" />
          ) : null}
          {value === o.value ? <View style={styles.vehicleCheck}><Icon name="check" color="k" size={14} /></View> : null}
          <Text style={value === o.value ? styles.choiceTextSelected : styles.choiceText}>{o.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function SectionCard({ title, icon, children }) {
  return (
    <View style={styles.card}>
      <View style={styles.sectionHead}>
        {icon ? <Icon name={icon} color="g" size={22} /> : null}
        <Text style={styles.sectionLabel}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

export default function ClientHome({ session, appName, page, onOpenCourses, onViewChange, onOpenAccount, onOpenNotifications, focus }) {
  const { width: winW } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const topPad = Math.max(insets.top, Platform.OS === 'android' ? StatusBar.currentHeight || 0 : 0);
  const [rides, setRides] = useState(undefined); // reservations en cours ; undefined = chargement initial
  const [view, setView] = useState('home'); // 'home' = mes reservations, 'book' = formulaire de commande
  const [pickup, setPickup] = useState(null);
  const [dropoff, setDropoff] = useState(null);
  const [stops, setStops] = useState([]); // points d'arret intermediaires
  const [priceEvents, setPriceEvents] = useState([]); // majorations d'evenement (salons...)
  const [roundTrip, setRoundTrip] = useState(false);
  const [returnDate, setReturnDate] = useState('');
  const [returnTime, setReturnTime] = useState('');
  const [vehicleCategory, setVehicleCategory] = useState(null);
  const [vehiclePhotos, setVehiclePhotos] = useState({});
  const [serviceType, setServiceType] = useState(null);
  const [durationHours, setDurationHours] = useState('3');
  const [forfaits, setForfaits] = useState([]);
  const [selectedForfaitId, setSelectedForfaitId] = useState(null);
  const [paymentMethod, setPaymentMethod] = useState(null);
  const [passengerCount, setPassengerCount] = useState('1');
  const [childSeats, setChildSeats] = useState(0);
  const [boosterSeats, setBoosterSeats] = useState(0);
  const [luggageCount, setLuggageCount] = useState(0);
  const [childAges, setChildAges] = useState('');
  const [clientNote, setClientNote] = useState('');
  const [transportNumber, setTransportNumber] = useState(''); // numero de vol ou de train (depart = aeroport ou gare)
  const [asap, setAsap] = useState(false); // course immediate, sans date
  const [rideDate, setRideDate] = useState('');
  const [rideTime, setRideTime] = useState('');
  const [history, setHistory] = useState([]); // courses terminees ou annulees
  const [price, setPrice] = useState(null);
  const [priceManual, setPriceManual] = useState(false);
  const [priceError, setPriceError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [fullName, setFullName] = useState('');
  const [isAdmin, setIsAdmin] = useState(false); // administrateur : acces au back-office depuis l'accueil
  const [prefillKey, setPrefillKey] = useState(0); // change a chaque pre-remplissage pour recreer les champs d'adresse
  const [homeMode, setHomeMode] = useState(false); // premier clic sur « Domicile » : la destination choisie sera memorisee

  async function fetchRides() {
    const { data } = await supabase
      .from('rides')
      .select(
        'id, pickup_address, dropoff_address, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, driver_id, ride_step, driver_lat, driver_lng, payment_method, vehicle_category, service_type, price, round_trip, leg, scheduled_at, created_at, passenger_count, luggage_count, child_seats, booster_seats, tracking_token, step_times, stop_addresses, duration_hours, transport_type, transport_number'
      )
      .eq('client_id', session.user.id)
      .in('status', ['pending', 'dispatched', 'accepted'])
      .limit(30);
    const when = (r) => new Date(r.scheduled_at ?? r.created_at).getTime();
    setRides((data ?? []).sort((a, b) => when(a) - when(b)));
  }

  async function fetchHistory() {
    const { data } = await supabase
      .from('rides')
      .select('id, pickup_address, dropoff_address, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, status, price, scheduled_at, created_at, rating, step_times')
      .eq('client_id', session.user.id)
      .in('status', ['completed', 'cancelled'])
      .order('created_at', { ascending: false })
      .limit(20);
    setHistory(data ?? []);
  }

  // Recharge l'historique quand le nombre de reservations en cours change (course terminee ou annulee).
  useEffect(() => {
    fetchHistory();
  }, [rides?.length]);

  useEffect(() => {
    fetchRides();
    const interval = setInterval(fetchRides, 3000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    supabase.from('profiles').select('full_name, role').eq('id', session.user.id).single().then(({ data }) => { setFullName(data?.full_name ?? ''); setIsAdmin(data?.role === 'admin'); });
  }, []);

  useEffect(() => {
    onViewChange?.(view);
  }, [view]);

  function openBooking({ pickup: p = null, dropoff: d = null, home = false } = {}) {
    setPickup(p);
    setDropoff(d);
    setHomeMode(home);
    setPrefillKey((k) => k + 1);
    setView('book');
  }

  async function handleShortcut(key) {
    if (key === 'home') {
      const saved = await AsyncStorage.getItem(HOME_KEY).catch(() => null);
      return saved ? openBooking({ dropoff: JSON.parse(saved) }) : openBooking({ home: true });
    }
    try {
      const [first] = await autocompleteAddress(SHORTCUT_QUERIES[key]);
      openBooking({ dropoff: first ? await getPlaceLocation(first.placeId) : null });
    } catch (e) {
      openBooking();
    }
  }

  function handleDropoff(loc) {
    setDropoff(loc);
    if (homeMode) AsyncStorage.setItem(HOME_KEY, JSON.stringify(loc)).catch(() => {});
  }

  // Bouton Retour d'Android : du formulaire de commande vers mes reservations.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (view === 'book') {
        setView('home');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [view]);

  // Photo d'un vehicule actif par gamme, pour illustrer le choix de gamme.
  useEffect(() => {
    supabase
      .from('vehicles')
      .select('vehicle_category, photo_url')
      .eq('active', true)
      .not('photo_url', 'is', null)
      .order('created_at', { ascending: true })
      .then(({ data }) => {
        const photos = {};
        (data ?? []).forEach((v) => {
          if (!photos[v.vehicle_category]) photos[v.vehicle_category] = v.photo_url;
        });
        setVehiclePhotos(photos);
      });
  }, []);

  useEffect(() => {
    if (!vehicleCategory) return;
    supabase
      .from('forfaits')
      .select('id, name, price')
      .eq('vehicle_category', vehicleCategory)
      .then(({ data }) => setForfaits(data ?? []));
  }, [vehicleCategory]);

  // Date de la course : le tarif (nuit, dimanche, ferie, evenement) est le sien, pas celui du moment de la saisie.
  const rideWhen = () => (!asap && parseDateTime(rideDate, rideTime)) || new Date();

  // Calcule automatiquement le prix estime des que les informations necessaires sont disponibles.
  useEffect(() => {
    setPrice(null);
    setPriceManual(false);
    setPriceError('');
    if (!vehicleCategory || !serviceType) return;

    if (serviceType === 'forfait') {
      const forfait = forfaits.find((f) => f.id === selectedForfaitId);
      if (forfait) setPrice(applyEventSurcharge(Number(forfait.price), priceEvents, vehicleCategory, rideWhen()));
      return;
    }

    if (serviceType === 'mise_a_disposition') {
      const hours = parseFloat(durationHours);
      if (!hours) return;
      supabase
        .from('pricing_hourly')
        .select('price_per_hour, min_hours')
        .eq('vehicle_category', vehicleCategory)
        .single()
        .then(({ data }) => {
          if (!data) return;
          if (hours < data.min_hours) {
            setPriceError(`Duree minimum : ${data.min_hours}h`);
            return;
          }
          setPrice(applyEventSurcharge(hours * data.price_per_hour, priceEvents, vehicleCategory, rideWhen()));
        });
      return;
    }

    if (serviceType === 'trajet_simple') {
      if (!pickup || !dropoff) return;
      Promise.all([
        supabase.from('pricing_simple').select('*').eq('vehicle_category', vehicleCategory).single(),
        supabase.from('pricing_zones').select('*').eq('vehicle_category', vehicleCategory).eq('active', true),
      ]).then(async ([{ data: pricing }, { data: zones }]) => {
        if (!pricing) return;
        try {
          const km = await getDistanceKm(pickup, dropoff, stops.filter(Boolean)); // arrets compris dans le kilometrage
          const result = computeTrajetSimplePrice({
            pricing,
            zones: zones ?? [],
            pickup,
            dropoff,
            km,
            when: rideWhen(),
            events: priceEvents,
          });
          setPrice(result.price);
          setPriceManual(result.manual);
        } catch (e) {
          setPriceError("Impossible de calculer le prix pour cet itineraire.");
        }
      });
    }
  }, [vehicleCategory, serviceType, pickup, dropoff, durationHours, selectedForfaitId, forfaits, stops, asap, rideDate, rideTime, priceEvents]);

  useEffect(() => {
    supabase.from('pricing_events').select('*').gte('ends_at', new Date().toISOString()).then(({ data }) => setPriceEvents(data ?? []));
  }, [view]);

  async function handleQuote() {
    setErrorMsg('');
    if (!clientNote.trim()) {
      setErrorMsg('Decrivez votre besoin dans la zone de communication libre.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/client/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ pickup: pickup?.address ?? null, dropoff: dropoff?.address ?? null, message: clientNote.trim() }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? 'Erreur');
    } catch (e) {
      setSubmitting(false);
      setErrorMsg('Envoi impossible, reessayez dans un instant.');
      return;
    }
    setSubmitting(false);
    setPickup(null);
    setDropoff(null);
    setServiceType(null);
    setClientNote('');
    setView('home');
    Alert.alert('Demande envoyee', 'Nous vous repondons rapidement avec votre devis.');
  }

  async function handleRequestRide() {
    setErrorMsg('');
    if (serviceType === 'devis') return handleQuote();
    if (!pickup || !dropoff) {
      setErrorMsg('Choisissez une adresse de depart et une destination dans la liste.');
      return;
    }
    if (!vehicleCategory) {
      setErrorMsg('Choisissez une gamme de vehicule.');
      return;
    }
    if (!serviceType) {
      setErrorMsg('Choisissez un service.');
      return;
    }
    if (serviceType === 'forfait' && !selectedForfaitId) {
      setErrorMsg('Choisissez un forfait.');
      return;
    }
    if (!paymentMethod) {
      setErrorMsg('Choisissez un mode de reglement.');
      return;
    }
    if (!price && !priceManual) {
      setErrorMsg('Le prix est en cours de calcul, patientez.');
      return;
    }
    if ((childSeats > 0 || boosterSeats > 0) && !childAges.trim()) {
      setErrorMsg("Indiquez l'age de l'enfant (siege auto ou rehausseur).");
      return;
    }
    let scheduledAt = null;
    if (!asap) {
      const when = parseDateTime(rideDate, rideTime);
      if (!when) {
        setErrorMsg("Indiquez la date et l'heure de la course (choisissez la date puis l'heure), ou cochez « Des que possible ».");
        return;
      }
      if (when < new Date()) {
        setErrorMsg('La date de la course est deja passee.');
        return;
      }
      scheduledAt = when.toISOString();
    }
    let returnScheduledAt = null;
    if (roundTrip) {
      const parsed = parseDateTime(returnDate, returnTime);
      if (!parsed) {
        setErrorMsg('Indiquez la date et l\'heure du retour.');
        return;
      }
      returnScheduledAt = parsed.toISOString();
    }
    const transportType = detectTransport(pickup.address);
    const transportNum = transportType ? transportNumber.trim().toUpperCase() : '';
    if (transportNum && !(transportType === 'vol' ? /^[A-Z0-9]{2,3}\s?-?\d{1,4}[A-Z]?$/ : /^[A-Z ]{0,12}\d{3,6}$/).test(transportNum)) {
      setErrorMsg(transportType === 'vol' ? 'Numéro de vol invalide (exemple : AF1234), ou laissez le champ vide.' : 'Numéro de train invalide (exemple : 8601), ou laissez le champ vide.');
      return;
    }
    setSubmitting(true);
    const { data: ride, error } = await supabase
      .from('rides')
      .insert({
        client_id: session.user.id,
        pickup_address: pickup.address,
        pickup_lat: pickup.lat,
        pickup_lng: pickup.lng,
        dropoff_address: dropoff.address,
        dropoff_lat: dropoff.lat,
        dropoff_lng: dropoff.lng,
        vehicle_category: vehicleCategory,
        payment_method: paymentMethod,
        service_type: serviceType,
        price: priceManual ? null : price,
        created_by: 'client',
        passenger_count: parseInt(passengerCount, 10) || 1,
        child_seats: childSeats,
        booster_seats: boosterSeats,
        luggage_count: luggageCount,
        child_ages: childSeats > 0 || boosterSeats > 0 ? childAges.trim() : null,
        client_note: clientNote.trim() || null,
        transport_type: transportNum ? transportType : null,
        transport_number: transportNum ? (transportType === 'vol' ? transportNum.replace(/[\s-]/g, '') : transportNum) : null,
        scheduled_at: scheduledAt,
        stop_addresses: stops.filter(Boolean).map((s) => s.address),
        round_trip: roundTrip,
        return_scheduled_at: returnScheduledAt,
        duration_hours: serviceType === 'mise_a_disposition' ? parseFloat(durationHours) : null,
        forfait_id: serviceType === 'forfait' ? selectedForfaitId : null,
      })
      .select()
      .single();
    setSubmitting(false);
    if (error) {
      setErrorMsg(error.message);
      return;
    }
    fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/notify/new-ride`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ rideId: ride.id }),
    }).catch(() => {});
    setPickup(null);
    setDropoff(null);
    setStops([]);
    setRoundTrip(false);
    setReturnDate('');
    setReturnTime('');
    setVehicleCategory(null);
    setServiceType(null);
    setSelectedForfaitId(null);
    setPaymentMethod(null);
    setPassengerCount('1');
    setChildSeats(0);
    setBoosterSeats(0);
    setLuggageCount(0);
    setChildAges('');
    setClientNote('');
    setTransportNumber('');
    setAsap(false);
    setRideDate('');
    setRideTime('');
    fetchRides();
    setView('home');
  }

  if (rides === undefined) {
    return <ActivityIndicator style={styles.container} color={theme.colors.accent} />;
  }

  if (view === 'home') {
    const name = fullName || session.user.user_metadata?.full_name || '';
    const words = name.trim().split(/\s+/).filter(Boolean);
    return (
      <HomeView
        session={session}
        appName={appName}
        firstName={words[0] ?? ''}
        fullName={name.trim()}
        isAdmin={isAdmin}
        page={page}
        onOpenCourses={onOpenCourses}
        initials={(words.length ? words.slice(0, 2).map((w) => w[0]).join('') : (session.user.email ?? '?')[0]).toUpperCase()}
        rides={rides}
        history={history}
        onBook={openBooking}
        onShortcut={handleShortcut}
        onChanged={fetchRides}
        onOpenAccount={onOpenAccount}
        onOpenNotifications={onOpenNotifications}
        focus={focus}
      />
    );
  }

  return (
    <ScrollView
      style={styles.scrollView}
      contentContainerStyle={styles.scrollContainer}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[styles.bookHeader, { height: topPad + 100, paddingTop: topPad + 8 }]}>
        <Image source={require('../assets/header-van.jpg')} style={{ position: 'absolute', right: 0, top: 0, width: Math.round(winW * 0.55), height: topPad + 100, resizeMode: 'cover' }} resizeMode="cover" />
        <View pointerEvents="none" style={{ position: 'absolute', right: 0, top: 0, width: Math.round(winW * 0.55), height: topPad + 100, flexDirection: 'row' }}>
          {Array.from({ length: 10 }, (_, i) => <View key={i} style={{ flex: 1, backgroundColor: `rgba(${theme.mode === 'light' ? '245,245,240' : '11,12,11'},${(1 - i / 9) ** 1.6})` }} />)}
        </View>
        <TouchableOpacity onPress={() => setView('home')} style={{ alignSelf: 'flex-start' }} accessibilityRole="button">
          <View style={styles.backRow}><Icon name="back" color="g" size={18} /><Text style={styles.backLink}>Mes réservations</Text></View>
        </TouchableOpacity>
        <Text style={styles.bookTitle}>Commander une course</Text>
        <View style={styles.bookUnderline} />
      </View>

      <SectionCard title="Trajet" icon="pin">
        <AddressAutocomplete key={`p${prefillKey}`} icon="pin" value={pickup?.address} placeholder="Adresse de départ" onSelect={setPickup} />
        {detectTransport(pickup?.address) ? (
          <View style={{ gap: 6 }}>
            <Text style={styles.mutedText}>{TRANSPORT_LABELS[detectTransport(pickup.address)].field} (facultatif) : votre chauffeur suivra son horaire d'arrivée.</Text>
            <TextInput
              style={styles.transportInput}
              value={transportNumber}
              onChangeText={setTransportNumber}
              placeholder={`Exemple : ${TRANSPORT_LABELS[detectTransport(pickup.address)].example}`}
              placeholderTextColor={theme.colors.textMuted}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={20}
            />
          </View>
        ) : null}
        {stops.map((stop, i) => (
          <View key={i} style={styles.stopRow}>
            <View style={{ flex: 1 }}>
              <AddressAutocomplete
                placeholder={`Point d'arret ${i + 1}`}
                onSelect={(loc) => setStops((prev) => prev.map((s, idx) => (idx === i ? loc : s)))}
              />
            </View>
            <TouchableOpacity onPress={() => setStops((prev) => prev.filter((_, idx) => idx !== i))}>
              <Icon name="close" color="m" size={22} style={styles.removeStop} />
            </TouchableOpacity>
          </View>
        ))}
        <TouchableOpacity onPress={() => setStops((prev) => [...prev, null])} style={styles.addStop} accessibilityRole="button">
          <Icon name="plusc" size={28} />
          <Text style={styles.addStopText}>Ajouter un point d'arrêt</Text>
        </TouchableOpacity>
        <View style={{ height: 8 }} />
        <AddressAutocomplete key={`d${prefillKey}`} icon="flag" value={dropoff?.address} placeholder="Destination" onSelect={handleDropoff} />
        {homeMode ? <Text style={styles.mutedText}>Cette adresse sera mémorisée comme votre domicile.</Text> : null}
        <TouchableOpacity style={styles.row} onPress={() => setRoundTrip((v) => !v)}>
          <View style={[styles.checkbox, roundTrip && styles.checkboxChecked]}>
            {roundTrip ? <Icon name="check" color="k" size={14} /> : null}
          </View>
          <Text style={styles.inlineLabel}>Aller-retour</Text>
        </TouchableOpacity>
        {roundTrip && (
          <View style={styles.row}>
            <DateField style={{ flex: 1 }} value={returnDate} onChange={setReturnDate} placeholder="Date du retour" />
            <TimeField style={{ flex: 1 }} value={returnTime} onChange={setReturnTime} placeholder="Heure" />
          </View>
        )}
      </SectionCard>

      {serviceType !== 'devis' && (
        <SectionCard title="Date et heure" icon="calendar">
          <TouchableOpacity style={styles.row} onPress={() => setAsap((v) => !v)}>
            <View style={[styles.checkbox, asap && styles.checkboxChecked]}>{asap ? <Icon name="check" color="k" size={14} /> : null}</View>
            <Text style={styles.inlineLabel}>Dès que possible</Text>
          </TouchableOpacity>
          {!asap && (
            <View style={styles.row}>
              <DateField style={{ flex: 1 }} value={rideDate} onChange={setRideDate} />
              <TimeField style={{ flex: 1 }} value={rideTime} onChange={setRideTime} />
            </View>
          )}
        </SectionCard>
      )}

      {serviceType !== 'devis' && (
        <SectionCard title="Gamme de véhicule" icon="van">
          <VehicleChoice value={vehicleCategory} onChange={setVehicleCategory} photos={vehiclePhotos} />
        </SectionCard>
      )}

      <SectionCard title="Service" icon="settings">
        <View style={styles.serviceRow}>
          {SERVICE_TYPES.map((o) => (
            <TouchableOpacity
              key={o.value}
              style={[styles.serviceTile, serviceType === o.value && styles.choiceOptionSelected]}
              onPress={() => setServiceType(o.value)}
            >
              <Icon name={o.icon} color={serviceType === o.value ? 'g' : 'm'} size={26} />
              <Text style={[serviceType === o.value ? styles.choiceTextSelected : styles.choiceText, styles.serviceLabel]}>{o.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {serviceType === 'trajet_simple' && (
          <View style={styles.choiceRow}>
            <View style={styles.inlineField}>
              <Text style={styles.inlineLabel}>Passagers</Text>
              <TextInput
                style={styles.durationInput}
                keyboardType="numeric"
                value={passengerCount}
                onChangeText={setPassengerCount}
              />
            </View>
            <View style={styles.inlineField}>
              <Text style={styles.inlineLabel}>Bagages</Text>
              <View style={styles.stepperRow}>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => setLuggageCount(Math.max(0, luggageCount - 1))}>
                  <Text style={styles.stepperText}>−</Text>
                </TouchableOpacity>
                <Text style={styles.stepperValue}>{luggageCount}</Text>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => setLuggageCount(luggageCount + 1)}>
                  <Text style={styles.stepperText}>+</Text>
                </TouchableOpacity>
              </View>
            </View>
            <View style={styles.inlineField}>
              <Text style={styles.inlineLabel}>Sieges auto</Text>
              <View style={styles.stepperRow}>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => setChildSeats(Math.max(0, childSeats - 1))}>
                  <Text style={styles.stepperText}>−</Text>
                </TouchableOpacity>
                <Text style={styles.stepperValue}>{childSeats}</Text>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => setChildSeats(childSeats + 1)}>
                  <Text style={styles.stepperText}>+</Text>
                </TouchableOpacity>
              </View>
            </View>
            <View style={styles.inlineField}>
              <Text style={styles.inlineLabel}>Rehausseurs</Text>
              <View style={styles.stepperRow}>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => setBoosterSeats(Math.max(0, boosterSeats - 1))}>
                  <Text style={styles.stepperText}>−</Text>
                </TouchableOpacity>
                <Text style={styles.stepperValue}>{boosterSeats}</Text>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => setBoosterSeats(boosterSeats + 1)}>
                  <Text style={styles.stepperText}>+</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        )}

        {serviceType === 'trajet_simple' && (childSeats > 0 || boosterSeats > 0) && (
          <View style={styles.inlineField}>
            <Text style={styles.inlineLabel}>Age de l'enfant (ex : 3 ans, ou 3 et 7 ans)</Text>
            <TextInput
              style={styles.durationInputWide}
              value={childAges}
              onChangeText={setChildAges}
              placeholder="Age(s) des enfants"
              placeholderTextColor={theme.colors.textMuted}
            />
          </View>
        )}

        {serviceType === 'mise_a_disposition' && (
          <View style={styles.inlineField}>
            <Text style={styles.inlineLabel}>Duree (heures)</Text>
            <TextInput
              style={styles.durationInput}
              keyboardType="numeric"
              value={durationHours}
              onChangeText={setDurationHours}
              placeholderTextColor={theme.colors.textMuted}
            />
          </View>
        )}

        {serviceType === 'forfait' && (
          <View style={styles.inlineField}>
            {forfaits.length === 0 ? (
              <Text style={styles.mutedText}>Aucun forfait disponible pour cette gamme.</Text>
            ) : (
              <View style={styles.stack}>
                {forfaits.map((f) => (
                  <TouchableOpacity
                    key={f.id}
                    style={[styles.stackRow, selectedForfaitId === f.id && styles.choiceOptionSelected]}
                    onPress={() => setSelectedForfaitId(f.id)}
                  >
                    <Text style={[selectedForfaitId === f.id ? styles.choiceTextSelected : styles.choiceText, styles.stackLabel]}>{f.name}</Text>
                    <Text style={[styles.forfaitPrice, selectedForfaitId === f.id && { color: theme.colors.accent }]}>{applyEventSurcharge(Number(f.price), priceEvents, vehicleCategory, rideWhen())} €</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>
        )}
      </SectionCard>

      {serviceType !== 'devis' && (
        <SectionCard title="Mode de règlement" icon="wallet">
          <SegmentedChoice options={PAYMENT_METHODS} value={paymentMethod} onChange={setPaymentMethod} />
        </SectionCard>
      )}

      <SectionCard title={serviceType === 'devis' ? 'Communication libre' : 'Informations complémentaires'} icon="info">
        <TextInput
          style={[styles.noteInput, serviceType === 'devis' && { minHeight: 140 }]}
          value={clientNote}
          onChangeText={setClientNote}
          placeholder={serviceType === 'devis' ? 'Decrivez votre besoin : date, horaires, nombre de personnes, evenement, trajets...' : "Numero de vol, code d'entree, precision sur le lieu de prise en charge..."}
          placeholderTextColor={theme.colors.textMuted}
          multiline
        />
      </SectionCard>

      {serviceType !== 'devis' && priceError ? <Text style={styles.error}>{priceError}</Text> : null}
      {serviceType === 'devis' ? null : priceManual ? (
        <Text style={styles.priceEstimate}>Prix fixe par le chauffeur a la prise en charge</Text>
      ) : price ? (
        <Text style={styles.priceEstimate}>Prix estime : {price} €</Text>
      ) : null}
      {errorMsg ? <Text style={styles.error}>{errorMsg}</Text> : null}
      <TouchableOpacity style={styles.button} onPress={handleRequestRide} disabled={submitting}>
        {submitting ? null : <Icon name="arrow" color="white" size={26} />}
        <Text style={styles.buttonText}>{submitting ? '...' : serviceType === 'devis' ? 'Envoyer ma demande de devis' : 'Demander une course'}</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = themedStyles(() => ({
  container: { width: '100%', flex: 1, alignItems: 'center', backgroundColor: theme.colors.background },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  backLink: { color: theme.colors.accent, fontWeight: '700' },
  scrollView: { width: '100%', flex: 1, backgroundColor: theme.colors.background },
  scrollContainer: { width: '100%', alignItems: 'center', gap: 14, padding: 20, backgroundColor: theme.colors.background },
  map: { width: '100%', flex: 1 },
  statusBar: { width: '100%', padding: 18, backgroundColor: theme.colors.card },
  title: { fontFamily: theme.fonts.title, fontSize: 24, marginBottom: 4, color: theme.colors.text, alignSelf: 'flex-start' },
  status: { fontSize: 16, textAlign: 'center', color: theme.colors.text, fontWeight: '600' },
  paymentLabel: { fontSize: 13, color: theme.colors.textMuted, textAlign: 'center', marginTop: 4 },
  driverBlock: { marginTop: 14, alignItems: 'center', gap: 4 },
  sectionLabel: { color: theme.colors.textMuted, fontSize: 12, fontWeight: '700' },
  contactRow: { flexDirection: 'row', gap: 10, marginTop: 8, width: '100%' },
  contactBtn: {
    flex: 1,
    backgroundColor: theme.colors.accent,
    borderRadius: theme.radius,
    paddingVertical: 12,
    alignItems: 'center',
  },
  contactBtnText: { color: theme.colors.accentText, fontWeight: '700' },
  card: {
    width: '100%',
    backgroundColor: theme.colors.card,
    borderWidth: 1,
    borderColor: theme.colors.cardBorder,
    borderRadius: 24,
    padding: 18,
    gap: 12,
  },
  sectionLabel: { fontWeight: '800', color: theme.colors.text, fontSize: 15, letterSpacing: 0.6, textTransform: 'uppercase' },
  mutedText: { color: theme.colors.textMuted },
  transportInput: { borderWidth: 1, borderColor: theme.colors.inputBorder, backgroundColor: theme.colors.input, color: theme.colors.text, borderRadius: theme.radius, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  choiceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, width: '100%' },
  choiceOption: {
    flex: 1,
    minWidth: 90,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    backgroundColor: theme.colors.input,
    borderRadius: theme.radius,
    paddingVertical: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  vehicleOption: {
    flex: 1,
    minWidth: 90,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    backgroundColor: theme.colors.input,
    borderRadius: theme.radius,
    padding: 8,
    alignItems: 'center',
  },
  vehiclePhoto: {
    width: '100%',
    height: 50,
    borderRadius: theme.radius - 4,
    marginBottom: 4,
  },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bookHeader: { alignSelf: 'stretch', marginHorizontal: -20, marginTop: -20, paddingHorizontal: 20, justifyContent: 'flex-start', overflow: 'hidden' },
  bookTitle: { color: theme.colors.text, fontSize: 25, fontWeight: '800', marginTop: 8, maxWidth: '66%' },
  bookUnderline: { width: 64, height: 4, borderRadius: 2, backgroundColor: theme.colors.accent, marginTop: 6 },
  addStop: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6, marginBottom: 2 },
  addStopText: { color: theme.colors.accent, fontSize: 16, fontWeight: '600' },
  vehicleCheck: { position: 'absolute', top: 4, right: 4, width: 24, height: 24, borderRadius: 12, backgroundColor: theme.colors.accent, alignItems: 'center', justifyContent: 'center' },
  vehicleCheckText: { color: '#0B0C0B', fontWeight: '800', fontSize: 14 },
  serviceRow: { flexDirection: 'row', gap: 8, width: '100%' },
  serviceTile: { flex: 1, minHeight: 88, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.cardBorder, backgroundColor: theme.colors.input, alignItems: 'center', justifyContent: 'center', gap: 6, padding: 6 },
  serviceLabel: { fontSize: 12.5, textAlign: 'center' },
  stack: { width: '100%', gap: 8 },
  stackRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    backgroundColor: theme.colors.input,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 14,
  },
  stackIcon: { fontSize: 20 },
  stackLabel: { flex: 1, fontSize: 15 },
  forfaitPrice: { color: theme.colors.accent, fontSize: 18, fontWeight: '800' },
  noteInput: {
    width: '100%',
    minHeight: 80,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    backgroundColor: theme.colors.input,
    borderRadius: theme.radius,
    padding: 10,
    color: theme.colors.text,
    textAlignVertical: 'top',
  },
  choiceOptionSelected: { backgroundColor: theme.colors.input, borderColor: theme.colors.accent, borderWidth: 2 },
  choiceIcon: { marginBottom: 2 },
  choiceText: { color: theme.colors.text, fontSize: 13 },
  choiceTextSelected: { color: theme.colors.text, fontWeight: '800', fontSize: 13 },
  inlineField: { marginTop: 4 },
  inlineLabel: { color: theme.colors.textMuted, marginBottom: 6, fontSize: 13 },
  durationInput: {
    width: 90,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    backgroundColor: theme.colors.input,
    borderRadius: theme.radius,
    padding: 10,
    color: theme.colors.text,
  },
  durationInputWide: {
    width: '100%',
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    backgroundColor: theme.colors.input,
    borderRadius: theme.radius,
    padding: 10,
    color: theme.colors.text,
  },
  priceEstimate: { fontFamily: theme.fonts.title, fontSize: 20, color: theme.colors.accent, marginTop: 4 },
  stopRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  removeStop: { marginHorizontal: 6 },
  link: { color: theme.colors.accent, marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  checkbox: {
    width: 28,
    height: 28,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: theme.colors.inputBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  checkboxMark: { color: theme.colors.accentText, fontSize: 13, fontWeight: '700' },
  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepperBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.inputBorder,
    backgroundColor: theme.colors.input,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperText: { color: theme.colors.text, fontSize: 16, fontWeight: '700' },
  stepperValue: { color: theme.colors.text, fontSize: 15, minWidth: 16, textAlign: 'center' },
  button: {
    width: '100%',
    backgroundColor: theme.colors.accent,
    borderRadius: 30,
    minHeight: 60,
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 4,
  },
  buttonText: { color: '#FFFFFF', fontWeight: '800', fontSize: 19 },
  error: { color: theme.colors.error },
}));
